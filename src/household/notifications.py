"""Native Web Push (VAPID/ECDH) notifications for the Household PWA."""

from __future__ import annotations

import base64
import ipaddress
import json
import logging
import os
import socket
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlparse

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from py_vapid import Vapid
from pywebpush import WebPushException, webpush

from household.config import (
    get_members,
    get_project_root,
    get_shared_scope,
    resolve_member,
    write_private_file,
)

logger = logging.getLogger(__name__)
from household.db import connect, init_db
from household.types import TaskDict
from household.engine import utc_now_iso


def get_vapid_keys_path() -> Path:
    env_path = os.environ.get("HOUSEHOLD_VAPID_PATH")
    if env_path:
        return Path(env_path).expanduser().resolve()
    return get_project_root() / "data" / "vapid_keys.json"


def validate_push_endpoint(endpoint: str) -> str:
    """Validate that a Web Push endpoint uses HTTPS:443 and resolves only to public IPs."""
    if not isinstance(endpoint, str) or not endpoint or endpoint != endpoint.strip():
        raise ValueError("Invalid Web Push endpoint")
    if any(ch in endpoint for ch in ("\r", "\n", "\x00")):
        raise ValueError("Invalid Web Push endpoint")
    parsed = urlparse(endpoint)
    if parsed.scheme != "https":
        raise ValueError("Invalid Web Push endpoint: scheme must be https")
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("Invalid Web Push endpoint: credentials are not allowed")
    hostname = parsed.hostname
    if not hostname:
        raise ValueError("Invalid Web Push endpoint: hostname is required")
    if parsed.port not in (None, 443):
        raise ValueError("Invalid Web Push endpoint: port must be 443")

    try:
        addr_infos = socket.getaddrinfo(hostname, 443, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise ValueError("Invalid Web Push endpoint: unable to resolve hostname") from exc
    if not addr_infos:
        raise ValueError("Invalid Web Push endpoint: unable to resolve hostname")

    for info in addr_infos:
        raw_ip = info[4][0]
        try:
            ip = ipaddress.ip_address(raw_ip)
        except ValueError as exc:
            raise ValueError("Invalid Web Push endpoint: invalid resolved IP") from exc
        if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
            ip = ip.ipv4_mapped
        if not ip.is_global:
            raise ValueError("Invalid Web Push endpoint: host must resolve to a public IP address")
    return endpoint


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def ensure_vapid_keys(keys_path: Path | None = None) -> dict[str, str]:
    """Load or generate a P-256 VAPID keypair stored locally with 0600 permissions."""
    path = keys_path or get_vapid_keys_path()
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))

    path.parent.mkdir(parents=True, exist_ok=True)
    private_key = ec.generate_private_key(ec.SECP256R1())
    private_pem = private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    ).decode("ascii")
    public_raw = private_key.public_key().public_bytes(
        encoding=serialization.Encoding.X962,
        format=serialization.PublicFormat.UncompressedPoint,
    )
    keys = {
        "private_pem": private_pem,
        "public_key": _b64url(public_raw),
        "subject": os.environ.get("HOUSEHOLD_VAPID_SUBJECT", ""),
    }
    write_private_file(path, json.dumps(keys, indent=2) + "\n")
    return keys


def _is_valid_vapid_subject(subject: str) -> bool:
    """Validate an HTTPS or mailto VAPID subject suitable for APNs/Web Push."""
    s = (subject or "").strip()
    if not s or any(ch in s for ch in ("\r", "\n", "\x00")):
        return False
    if s.startswith("mailto:"):
        addr = s[len("mailto:") :]
        local, sep, domain = addr.partition("@")
        return bool(sep and local and domain and "." in domain and "localhost" not in domain.lower())
    parsed = urlparse(s)
    if parsed.scheme != "https" or not parsed.hostname:
        return False
    host = parsed.hostname.lower()
    if host in ("localhost", "127.0.0.1", "::1") or host.endswith(".localhost") or host.endswith(".example"):
        return False
    return True


def update_vapid_subject(subject: str, keys_path: Path | None = None) -> None:
    """Persist a valid HTTPS/mailto VAPID subject (required by Apple APNs)."""
    if not _is_valid_vapid_subject(subject):
        return
    path = keys_path or get_vapid_keys_path()
    keys = ensure_vapid_keys(path)
    if keys.get("subject") != subject:
        keys["subject"] = subject
        write_private_file(path, json.dumps(keys, indent=2) + "\n")


class NotificationService:
    """Manage browser/iPhone PWA Web Push subscriptions and send encrypted alerts."""

    def __init__(
        self,
        db_path: Path | str | None = None,
        keys_path: Path | None = None,
    ) -> None:
        self.db_path = init_db(db_path)
        self.keys_path = keys_path or get_vapid_keys_path()

    def public_key(self) -> str:
        return ensure_vapid_keys(self.keys_path)["public_key"]

    def subscribe(
        self,
        scope: str,
        subscription: dict[str, Any],
        *,
        user_agent: str = "",
    ) -> dict[str, Any]:
        endpoint = subscription.get("endpoint")
        keys = subscription.get("keys") or {}
        p256dh = keys.get("p256dh")
        auth = keys.get("auth")
        if not endpoint or not p256dh or not auth:
            raise ValueError("Invalid Web Push subscription: endpoint, keys.p256dh, and keys.auth are required")
        endpoint = validate_push_endpoint(str(endpoint))

        now = utc_now_iso()
        with connect(self.db_path) as conn:
            conn.execute(
                "INSERT INTO push_subscriptions (scope, endpoint, p256dh, auth, user_agent, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(endpoint) DO UPDATE SET scope = excluded.scope, p256dh = excluded.p256dh, "
                "auth = excluded.auth, user_agent = excluded.user_agent",
                (scope, endpoint, p256dh, auth, user_agent, now),
            )
            row = conn.execute(
                "SELECT id, scope, endpoint, user_agent, created_at FROM push_subscriptions WHERE endpoint = ?",
                (endpoint,),
            ).fetchone()
        return dict(row)

    def unsubscribe(self, endpoint: str) -> bool:
        with connect(self.db_path) as conn:
            cur = conn.execute(
                "DELETE FROM push_subscriptions WHERE endpoint = ?", (endpoint,)
            )
            return cur.rowcount > 0

    def list_subscriptions(self, scope: str | None = None) -> list[dict[str, Any]]:
        with connect(self.db_path) as conn:
            if scope and scope.lower() != "shared":
                rows = conn.execute(
                    "SELECT id, scope, endpoint, p256dh, auth, user_agent, created_at "
                    "FROM push_subscriptions WHERE LOWER(scope) = LOWER(?)",
                    (scope,),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT id, scope, endpoint, p256dh, auth, user_agent, created_at "
                    "FROM push_subscriptions"
                ).fetchall()
        return [dict(r) for r in rows]

    def send_push(
        self,
        title: str,
        body: str,
        *,
        scope: str = "Shared",
        url: str = "/",
    ) -> dict[str, Any]:
        """Send a Web Push notification to matching device subscriptions."""
        keys = ensure_vapid_keys(self.keys_path)
        vapid = Vapid.from_pem(keys["private_pem"].encode("ascii"))
        subject = (
            os.environ.get("HOUSEHOLD_VAPID_SUBJECT")
            or keys.get("subject")
            or "https://household.ts.net"
        )
        subs = self.list_subscriptions(scope=scope)
        safe_title = title if len(title) <= 120 else f"{title[:119]}…"
        safe_body = body if len(body) <= 1000 else f"{body[:999]}…"
        safe_url = url[:500] if url else "/"
        payload = json.dumps({"title": safe_title, "body": safe_body, "url": safe_url})

        sent = 0
        removed = 0
        errors: list[str] = []

        for sub in subs:
            try:
                validated_endpoint = validate_push_endpoint(str(sub["endpoint"]))
            except ValueError as exc:
                errors.append(str(exc))
                continue
            sub_info = {
                "endpoint": validated_endpoint,
                "keys": {"p256dh": sub["p256dh"], "auth": sub["auth"]},
            }
            try:
                webpush(
                    subscription_info=sub_info,
                    data=payload,
                    vapid_private_key=vapid,
                    vapid_claims={"sub": subject},
                    ttl=3600,
                    timeout=10.0,
                )
                sent += 1
            except WebPushException as exc:
                status_code = getattr(getattr(exc, "response", None), "status_code", None)
                if status_code in (404, 410):
                    self.unsubscribe(sub["endpoint"])
                    removed += 1
                else:
                    errors.append(str(exc))
            except Exception as exc:  # pragma: no cover
                errors.append(str(exc))

        action = "push_sent" if sent > 0 else ("push_failed" if errors else "push_no_devices")
        log_details = {
            "title": title,
            "body": body,
            "scope": scope,
            "sent": sent,
            "matched_devices": len(subs),
            "removed_expired": removed,
        }
        if errors:
            log_details["errors"] = errors[:3]
        with connect(self.db_path) as conn:
            conn.execute(
                "INSERT INTO activity_log (entity_type, entity_id, action, actor, details, created_at) "
                "VALUES ('notification', ?, ?, 'notifications', ?, ?)",
                (scope, action, json.dumps(log_details, sort_keys=True), utc_now_iso()),
            )

        return {
            "scope": scope,
            "matched_devices": len(subs),
            "sent": sent,
            "removed_expired": removed,
            "errors": errors,
        }

    def list_notifications(
        self,
        *,
        scope: str | None = None,
        limit: int = 30,
        before_id: int | None = None,
    ) -> list[dict[str, Any]]:
        """Return past push notifications (newest first), optionally scoped to a member + Shared."""
        capped = max(1, min(int(limit), 200))
        shared = get_shared_scope()
        clauses = ["LOWER(entity_type) = 'notification'"]
        params: list[Any] = []
        if before_id is not None:
            clauses.append("id < ?")
            params.append(int(before_id))
        if scope and scope.strip().lower() != "all":
            clauses.append("LOWER(entity_id) IN (LOWER(?), LOWER(?))")
            params.extend([scope.strip(), shared])
        sql = f"SELECT * FROM activity_log WHERE {' AND '.join(clauses)} ORDER BY id DESC LIMIT ?"
        params.append(capped)
        with connect(self.db_path) as conn:
            rows = conn.execute(sql, params).fetchall()
        results: list[dict[str, Any]] = []
        for r in rows:
            try:
                details = json.loads(r["details"]) if r["details"] else {}
            except (TypeError, ValueError):
                details = {}
            results.append(
                {
                    "id": r["id"],
                    "title": str(details.get("title") or "Household"),
                    "body": str(details.get("body") or ""),
                    "scope": str(details.get("scope") or r["entity_id"] or shared),
                    "action": str(r["action"] or ""),
                    "sent": int(details.get("sent") or 0),
                    "matched_devices": int(details.get("matched_devices") or 0),
                    "errors": details.get("errors") if isinstance(details.get("errors"), list) else [],
                    "created_at": str(r["created_at"] or ""),
                }
            )
        return results


def other_member_scopes(actor: str | None) -> list[str]:
    """Return all configured household members other than `actor`."""
    low = (actor or "").strip().lower()
    members = get_members()
    if not low or low not in {m.lower() for m in members}:
        return []
    return [m for m in members if m.lower() != low]


def notify_task_assigned(
    notifier: NotificationService,
    task: TaskDict,
    *,
    actor: str,
    is_reassignment: bool = False,
) -> dict[str, Any] | None:
    """Send a push alert when a task is created for or reassigned to another member (or Shared)."""
    if task.get("status") not in ("todo", "in_progress"):
        return None
    others = other_member_scopes(actor)
    if not others:
        return None
    scope = str(task.get("scope") or "")
    scope_low = scope.lower()
    shared_low = get_shared_scope().lower()
    actor_clean = resolve_member(actor) or actor

    targets: list[str] = []
    if scope_low == shared_low and shared_low:
        targets = others
        title = "Task Shared with You" if is_reassignment else f"New Shared Task from {actor_clean}"
    else:
        matched = next((m for m in others if m.lower() == scope_low), None)
        if not matched:
            return None
        targets = [matched]
        title = "Task Assigned to You" if is_reassignment else f"New Task from {actor_clean}"

    proj_suffix = f" ({task['project_title']})" if task.get("project_title") else ""
    body = f"{task['title']}{proj_suffix}"
    if is_reassignment:
        body = f"{actor_clean}: {body}"
    task_url = f"/?task={quote(str(task['id']), safe='')}" if task.get("id") else "/"
    last_res: dict[str, Any] | None = None
    for target in targets:
        try:
            last_res = notifier.send_push(title=title, body=body, scope=target, url=task_url)
        except Exception:
            continue
    return last_res


def notify_tasks_unblocked_by_completion(
    notifier: NotificationService,
    completed_task: TaskDict | None,
    newly_unblocked: list[TaskDict],
    *,
    actor: str,
) -> list[dict[str, Any]]:
    """Notify other household member(s) when completing a task unblocks their task (or a Shared task)."""
    others = other_member_scopes(actor)
    if not others or not newly_unblocked:
        return []
    actor_clean = resolve_member(actor) or actor
    shared_low = get_shared_scope().lower()
    completed_title = (
        str(completed_task.get("title") or completed_task.get("id") or "a task")
        if completed_task is not None
        else "a task"
    )
    results: list[dict[str, Any]] = []

    for task in newly_unblocked:
        scope_low = str(task.get("scope") or "").lower()
        targets: list[str] = []
        if scope_low == shared_low and shared_low:
            targets = others
            title = "Shared Task Unblocked"
        else:
            matched = next((m for m in others if m.lower() == scope_low), None)
            if not matched:
                continue
            targets = [matched]
            title = "Task Unblocked"
        body = f"{task['title']} — {actor_clean} completed \"{completed_title}\""
        task_url = f"/?task={quote(str(task['id']), safe='')}" if task.get("id") else "/"
        for target in targets:
            try:
                results.append(notifier.send_push(title=title, body=body, scope=target, url=task_url))
            except Exception:
                continue
    return results

"""Optional lightweight household web authentication (disabled by default)."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import time
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping

from household.config import get_auth_path

SESSION_COOKIE_NAME = "hh_session"
SESSION_TTL_SECONDS = 30 * 24 * 60 * 60  # 30 days
SLIDING_RENEWAL_THRESHOLD_SECONDS = 7 * 24 * 60 * 60  # renew after 7 days

_SCRYPT_N = 2**14
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32

# Mtime cache keyed by resolved path -> (mtime_ns, parsed_dict)
_AUTH_CACHE: dict[Path, tuple[int, dict[str, Any]]] = {}


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def generate_passphrase() -> str:
    """Generate a high-entropy URL-safe household passphrase (~144 bits)."""
    return secrets.token_urlsafe(18)


def _hash_passphrase(passphrase: str, salt: bytes) -> bytes:
    return hashlib.scrypt(
        passphrase.encode("utf-8"),
        salt=salt,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        dklen=_SCRYPT_DKLEN,
    )


def _write_auth_file(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    _AUTH_CACHE.pop(path.resolve(), None)


def load_auth_config(path: Path | None = None) -> dict[str, Any] | None:
    """Load data/web_auth.json if it exists (cached by mtime)."""
    resolved = (path or get_auth_path()).resolve()
    if not resolved.exists():
        _AUTH_CACHE.pop(resolved, None)
        return None
    try:
        mtime_ns = resolved.stat().st_mtime_ns
    except OSError:
        return None
    cached = _AUTH_CACHE.get(resolved)
    if cached is not None and cached[0] == mtime_ns:
        return cached[1]
    try:
        raw = json.loads(resolved.read_text(encoding="utf-8"))
    except Exception:
        return None
    if not isinstance(raw, dict):
        return None
    _AUTH_CACHE[resolved] = (mtime_ns, raw)
    return raw


def is_auth_enabled(path: Path | None = None) -> bool:
    cfg = load_auth_config(path)
    return bool(
        cfg
        and cfg.get("enabled") is True
        and cfg.get("salt_hex")
        and cfg.get("passphrase_hash_hex")
        and cfg.get("signing_secret_hex")
    )


def verify_passphrase(cfg: dict[str, Any], passphrase: str) -> bool:
    if not passphrase:
        return False
    try:
        salt = bytes.fromhex(str(cfg["salt_hex"]))
        expected = bytes.fromhex(str(cfg["passphrase_hash_hex"]))
    except (KeyError, ValueError):
        return False
    actual = _hash_passphrase(passphrase, salt)
    return hmac.compare_digest(actual, expected)


def create_session_token(cfg: dict[str, Any], *, now: int | None = None) -> str:
    """Create an HMAC-SHA256 signed session token: v1.<issued_at>.<nonce>.<sig>."""
    issued_at = int(time.time()) if now is None else int(now)
    nonce = secrets.token_hex(12)
    payload = f"v1.{issued_at}.{nonce}"
    secret = bytes.fromhex(str(cfg["signing_secret_hex"]))
    sig = hmac.new(secret, payload.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{payload}.{sig}"


def verify_session_token(
    cfg: dict[str, Any],
    token: str | None,
    *,
    now: int | None = None,
) -> tuple[bool, bool]:
    """Verify a signed session token. Returns (is_valid, should_renew)."""
    if not token or not isinstance(token, str):
        return (False, False)
    parts = token.split(".")
    if len(parts) != 4 or parts[0] != "v1":
        return (False, False)
    _, issued_str, nonce, sig = parts
    try:
        issued_at = int(issued_str)
        secret = bytes.fromhex(str(cfg["signing_secret_hex"]))
    except (KeyError, ValueError):
        return (False, False)
    payload = f"v1.{issued_str}.{nonce}"
    expected_sig = hmac.new(secret, payload.encode("ascii"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected_sig):
        return (False, False)
    current = int(time.time()) if now is None else int(now)
    age = current - issued_at
    if age < -60 or age > SESSION_TTL_SECONDS:
        return (False, False)
    return (True, age >= SLIDING_RENEWAL_THRESHOLD_SECONDS)


def is_trusted_tailnet_request(cfg: dict[str, Any], headers: Mapping[str, str]) -> bool:
    """Return True iff trust_tailnet is enabled and Tailscale verified a tailnet peer (not Funnel)."""
    if not cfg.get("trust_tailnet"):
        return False
    # Case-insensitive lookup across Starlette/FastAPI Headers or plain dicts
    lowered = {k.lower(): v for k, v in headers.items()}
    if lowered.get("tailscale-funnel-request", "").strip():
        return False
    return bool(lowered.get("tailscale-user-login", "").strip())


def enable_web_auth(
    *,
    passphrase: str | None = None,
    trust_tailnet: bool = False,
    path: Path | None = None,
) -> tuple[dict[str, Any], str]:
    """Enable web auth with a generated or user-provided passphrase. Returns (status, plaintext_passphrase)."""
    resolved = path or get_auth_path()
    plain = (passphrase or "").strip() or generate_passphrase()
    if len(plain) < 8:
        raise ValueError("Passphrase must be at least 8 characters long.")
    salt = secrets.token_bytes(16)
    pw_hash = _hash_passphrase(plain, salt)
    signing_secret = secrets.token_bytes(32)
    data = {
        "enabled": True,
        "trust_tailnet": bool(trust_tailnet),
        "salt_hex": salt.hex(),
        "passphrase_hash_hex": pw_hash.hex(),
        "signing_secret_hex": signing_secret.hex(),
        "updated_at": _utc_now_iso(),
    }
    _write_auth_file(resolved, data)
    return (get_web_auth_status(resolved), plain)


def rotate_web_auth(
    *,
    passphrase: str | None = None,
    trust_tailnet: bool | None = None,
    path: Path | None = None,
) -> tuple[dict[str, Any], str]:
    """Rotate passphrase and signing secret (invalidates all existing sessions)."""
    resolved = path or get_auth_path()
    existing = load_auth_config(resolved) or {}
    effective_trust = (
        bool(existing.get("trust_tailnet", False))
        if trust_tailnet is None
        else bool(trust_tailnet)
    )
    return enable_web_auth(
        passphrase=passphrase,
        trust_tailnet=effective_trust,
        path=resolved,
    )


def disable_web_auth(path: Path | None = None) -> dict[str, Any]:
    """Disable web auth (keeps file non-secret or marks disabled)."""
    resolved = path or get_auth_path()
    if resolved.exists():
        existing = load_auth_config(resolved) or {}
        existing["enabled"] = False
        existing["updated_at"] = _utc_now_iso()
        _write_auth_file(resolved, existing)
    return get_web_auth_status(resolved)


def get_web_auth_status(path: Path | None = None) -> dict[str, Any]:
    """Return safe public/admin metadata about web auth (no hashes or secrets)."""
    resolved = (path or get_auth_path()).resolve()
    cfg = load_auth_config(resolved)
    enabled = is_auth_enabled(resolved)
    return {
        "enabled": enabled,
        "trust_tailnet": bool(cfg.get("trust_tailnet", False)) if cfg else False,
        "path": str(resolved),
        "updated_at": cfg.get("updated_at") if cfg else None,
    }


def extract_client_ip(headers: Mapping[str, str], fallback_host: str | None) -> str:
    """Extract client IP respecting X-Forwarded-For (used by Tailscale Funnel / reverse proxies)."""
    lowered = {k.lower(): v for k, v in headers.items()}
    xff = lowered.get("x-forwarded-for", "").strip()
    if xff:
        first = xff.split(",")[0].strip()
        if first:
            return first
    return (fallback_host or "unknown").strip() or "unknown"


class LoginRateLimiter:
    """Simple in-memory sliding-window rate limiter for POST /api/auth/login."""

    def __init__(self, *, max_attempts: int = 5, window_seconds: int = 300) -> None:
        self.max_attempts = max_attempts
        self.window_seconds = window_seconds
        self._attempts: dict[str, deque[float]] = {}

    def _prune(self, key: str, now: float) -> deque[float]:
        q = self._attempts.get(key)
        if q is None:
            return deque()
        cutoff = now - self.window_seconds
        while q and q[0] <= cutoff:
            q.popleft()
        if not q:
            self._attempts.pop(key, None)
        return q

    def check_allowed(self, key: str, *, now: float | None = None) -> tuple[bool, int]:
        ts = time.monotonic() if now is None else now
        q = self._prune(key, ts)
        if len(q) >= self.max_attempts:
            retry_after = max(1, int(self.window_seconds - (ts - q[0])) + 1)
            return (False, retry_after)
        return (True, 0)

    def record_failure(self, key: str, *, now: float | None = None) -> None:
        ts = time.monotonic() if now is None else now
        q = self._prune(key, ts)
        q.append(ts)
        self._attempts[key] = q

    def record_success(self, key: str) -> None:
        self._attempts.pop(key, None)

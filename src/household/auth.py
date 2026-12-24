"""Optional lightweight household web authentication (disabled by default)."""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import os
import secrets
import time
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping

from household.config import get_auth_path, write_private_file

SESSION_COOKIE_NAME = "hh_session"
SESSION_TTL_SECONDS = 30 * 24 * 60 * 60  # 30 days
SLIDING_RENEWAL_THRESHOLD_SECONDS = 7 * 24 * 60 * 60  # renew after 7 days

_SCRYPT_N = 2**14
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32

# File-signature cache keyed by resolved path -> ((mtime_ns, size, ino), parsed_dict)
_AUTH_CACHE: dict[Path, tuple[tuple[int, int, int], dict[str, Any]]] = {}


class AuthConfigError(RuntimeError):
    """Raised when an existing web_auth.json cannot be safely read or parsed."""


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
    write_private_file(path, json.dumps(data, indent=2) + "\n")
    _AUTH_CACHE.pop(path.resolve(), None)


def load_auth_config(path: Path | None = None) -> dict[str, Any] | None:
    """Load data/web_auth.json if it exists (cached by file signature).

    Returns None only when the file does not exist. Raises AuthConfigError if
    an existing file cannot be read or contains invalid JSON/schema so callers
    can fail closed instead of silently disabling authentication.
    """
    resolved = (path or get_auth_path()).resolve()
    try:
        st = resolved.stat()
    except FileNotFoundError:
        _AUTH_CACHE.pop(resolved, None)
        return None
    except OSError as exc:
        _AUTH_CACHE.pop(resolved, None)
        raise AuthConfigError(f"Unable to stat auth config: {exc}") from exc
    sig = (st.st_mtime_ns, st.st_size, st.st_ino)
    cached = _AUTH_CACHE.get(resolved)
    if cached is not None and cached[0] == sig:
        return cached[1]
    try:
        raw = json.loads(resolved.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError) as exc:
        _AUTH_CACHE.pop(resolved, None)
        raise AuthConfigError(f"Unable to parse auth config: {exc}") from exc
    if not isinstance(raw, dict):
        _AUTH_CACHE.pop(resolved, None)
        raise AuthConfigError("Auth config must be a JSON object")
    _AUTH_CACHE[resolved] = (sig, raw)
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


def is_trusted_proxy_ip(client_host: str | None) -> bool:
    """Return True if client_host is loopback or in HOUSEHOLD_TRUSTED_PROXIES."""
    if not client_host:
        return False
    try:
        ip = ipaddress.ip_address(client_host.strip())
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    if ip.is_loopback:
        return True
    extra = os.environ.get("HOUSEHOLD_TRUSTED_PROXIES", "")
    for entry in extra.split(","):
        candidate = entry.strip()
        if not candidate:
            continue
        try:
            net = ipaddress.ip_network(candidate, strict=False)
        except ValueError:
            continue
        if ip in net:
            return True
    return False


def is_trusted_tailnet_request(
    cfg: dict[str, Any],
    headers: Mapping[str, str],
    *,
    client_host: str | None = None,
) -> bool:
    """Return True iff trust_tailnet is enabled, peer is a trusted proxy, and Tailscale verified a tailnet peer (not Funnel)."""
    if not cfg.get("trust_tailnet"):
        return False
    if not is_trusted_proxy_ip(client_host):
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
        existing = dict(load_auth_config(resolved) or {})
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
    """Extract client IP, honoring X-Forwarded-For only from a trusted proxy peer.

    When behind a trusted proxy, returns the rightmost hop that is not itself a
    trusted proxy so spoofed client-supplied leftmost entries cannot bypass rate limiting.
    """
    host = (fallback_host or "").strip()
    if is_trusted_proxy_ip(host):
        lowered = {k.lower(): v for k, v in headers.items()}
        xff = lowered.get("x-forwarded-for", "").strip()
        if xff:
            hops = [p.strip() for p in xff.split(",") if p.strip()]
            for hop in reversed(hops):
                if not is_trusted_proxy_ip(hop):
                    return hop
            if hops:
                return hops[0]
    return host or "unknown"


class LoginRateLimiter:
    """Simple in-memory bounded sliding-window rate limiter for POST /api/auth/login."""

    def __init__(
        self,
        *,
        max_attempts: int = 5,
        window_seconds: int = 300,
        max_entries: int = 4096,
    ) -> None:
        self.max_attempts = max_attempts
        self.window_seconds = window_seconds
        self.max_entries = max_entries
        self._attempts: dict[str, deque[float]] = {}

    def _sweep_expired(self, now: float) -> None:
        cutoff = now - self.window_seconds
        expired = [k for k, q in self._attempts.items() if not q or q[-1] <= cutoff]
        for k in expired:
            self._attempts.pop(k, None)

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
        if key not in self._attempts and len(self._attempts) >= self.max_entries:
            self._sweep_expired(ts)
            while len(self._attempts) >= self.max_entries:
                self._attempts.pop(next(iter(self._attempts)))
        q = self._prune(key, ts)
        q.append(ts)
        self._attempts[key] = q

    def record_success(self, key: str) -> None:
        self._attempts.pop(key, None)

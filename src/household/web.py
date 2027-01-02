"""FastAPI web dashboard + PWA backend for Household Agent."""

from __future__ import annotations

import asyncio
import base64
import binascii
import json
import os
import re
from collections.abc import AsyncIterator
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Awaitable, Callable, Literal
from urllib.parse import parse_qs, quote
from zoneinfo import ZoneInfo

import uvicorn
from fastapi import BackgroundTasks, FastAPI, HTTPException, Query, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, Response, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from household.auth import (
    AuthConfigError,
    SESSION_COOKIE_NAME,
    SESSION_TTL_SECONDS,
    LoginRateLimiter,
    create_session_token,
    extract_bearer_token,
    extract_client_ip,
    is_auth_enabled,
    is_trusted_proxy_ip,
    is_trusted_tailnet_request,
    load_auth_config,
    verify_api_token,
    verify_passphrase,
    verify_session_token,
)
from household.config import (
    bootstrap_config_from_env,
    get_household_config,
    get_members,
    get_shared_scope,
    resolve_member,
)
from household.engine import ConflictError, HouseholdEngine, slugify
from household.exporter import ExportOptions, render_project_md
from household.gmail_client import GmailAuthError, ReadOnlyGmailClient, build_effective_query
from household.skill import (
    build_http_skill_data,
    render_http_skill_markdown,
    render_llms_txt_unauthenticated,
)
from household.notifications import (
    NotificationService,
    notify_task_assigned,
    notify_tasks_unblocked_by_completion,
    other_member_scopes,
    update_vapid_subject,
)
from household.presence import (
    forward_geofency_webhook,
    get_geofency_forward_targets,
    list_presence,
    parse_geofency_event,
    record_presence,
    record_presence_test,
    set_manual_presence,
    verify_geofency_token,
)
from household.ui import get_cached_index_html
from household.types import (
    ActivityEntry,
    CascadeMode,
    CompleteTaskResult,
    DependencyDict,
    DependencyType,
    Priority,
    ProjectDict,
    ProjectStatus,
    ResolveDependencyStatus,
    TaskDict,
    TaskPriority,
    TaskStatus,
)

STATIC_DIR = Path(__file__).resolve().parent / "static"

IN_APP_DOCS: dict[str, tuple[str, str]] = {
    "walkthroughs": ("Walkthroughs", "WALKTHROUGHS.md"),
    "user-guide": ("User Guide", "USER_GUIDE.md"),
    "power-user": ("Power User", "POWER_USER.md"),
    "agent": ("Agent Guide", "AGENT.md"),
}


def _find_doc_file(filename: str) -> Path | None:
    candidates = [
        Path("/app/docs") / filename,
        Path(__file__).resolve().parents[2] / "docs" / filename,
        Path.cwd() / "docs" / filename,
    ]
    for path in candidates:
        if path.is_file():
            return path
    return None

OpenClawRunner = Callable[[str, str], Awaitable[str]]
OpenClawResetter = Callable[[str], Awaitable[dict[str, Any]]]


# ------------------------------------------------------------------
# Request schemas
# ------------------------------------------------------------------


class AuthLogin(BaseModel):
    passphrase: str = ""
    token: str = ""


class ProjectCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str
    scope: str | None = None
    description: str = ""
    status: ProjectStatus = "active"
    priority: Priority | int = "medium"
    place: str | None = None
    due_at: str | None = None
    defer_until: str | None = None
    recurrence: dict[str, Any] | None = None
    tags: list[str] | None = None
    metadata: dict[str, Any] | None = None
    actor: str = "Shared"


class ProjectMove(BaseModel):
    model_config = ConfigDict(extra="forbid")
    new_scope: str
    cascade_tasks: CascadeMode = "none"
    actor: str = "Shared"


class ProjectUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = None
    description: str | None = None
    scope: str | None = None
    status: ProjectStatus | None = None
    priority: Priority | int | None = None
    place: str | None = None
    clear_place: bool = False
    due_at: str | None = None
    clear_due_at: bool = False
    defer_until: str | None = None
    clear_defer_until: bool = False
    recurrence: dict[str, Any] | None = None
    clear_recurrence: bool = False
    tags: list[str] | None = None
    metadata: dict[str, Any] | None = None
    complete_open_tasks: bool = False
    expected_updated_at: str | None = None
    actor: str = "Shared"


class TaskCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str
    project_id: str | None = None
    scope: str | None = None
    description: str = ""
    priority: TaskPriority | int | None = None
    place: str | None = None
    due_at: str | None = None
    defer_until: str | None = None
    recurrence: dict[str, Any] | None = None
    remind_at: str | None = None
    checklist: list[Any] | None = None
    checklist_ordered: bool | None = None
    tags: list[str] | None = None
    metadata: dict[str, Any] | None = None
    client_request_id: str | None = None
    actor: str = "Shared"


class TaskGraphCreate(TaskCreate):
    blockers: list[dict[str, Any]] = Field(default_factory=list)


class TaskUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = None
    description: str | None = None
    project_id: str | None = None
    clear_project: bool = False
    scope: str | None = None
    status: TaskStatus | None = None
    priority: TaskPriority | int | None = None
    place: str | None = None
    clear_place: bool = False
    due_at: str | None = None
    clear_due_at: bool = False
    defer_until: str | None = None
    clear_defer_until: bool = False
    recurrence: dict[str, Any] | None = None
    clear_recurrence: bool = False
    remind_at: str | None = None
    clear_remind_at: bool = False
    checklist: list[Any] | None = None
    checklist_ordered: bool | None = None
    tags: list[str] | None = None
    metadata: dict[str, Any] | None = None
    expected_updated_at: str | None = None
    actor: str = "Shared"


class PresenceUpdate(BaseModel):
    member: str
    place: str
    present: bool
    expected_updated_at: str | None = None


class TaskComplete(BaseModel):
    actor: str = "Shared"
    expected_due_at: str | None = None


class ChecklistOpsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ops: list[dict[str, Any]]
    actor: str = "Shared"


class DependencyCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dep_type: DependencyType
    target_task_id: str | None = None
    target_project_id: str | None = None
    unlock_at: str | None = None
    description: str = ""
    source_query: str = ""
    metadata: dict[str, Any] | None = None
    actor: str = "Shared"


class DependencyResolve(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: ResolveDependencyStatus = "satisfied"
    satisfied_by: str = "Shared"
    note: str | None = None


class DependencyUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    description: str | None = None
    source_query: str | None = None
    unlock_at: str | None = None
    metadata: dict[str, Any] | None = None
    actor: str = "Shared"


class AgentMessage(BaseModel):
    message: str = Field(..., min_length=1)
    sender: str = "Shared"


class AgentResetRequest(BaseModel):
    sender: str = "Shared"


class TagRename(BaseModel):
    model_config = ConfigDict(extra="forbid")
    new_tag: str
    actor: str = "Shared"


class TimezoneUpdate(BaseModel):
    timezone: str
    scope: str | None = None
    set_default_if_unset: bool = True
    actor: str = "Shared"


class DigestSettingsUpdate(BaseModel):
    scope: str = "Shared"
    enabled: bool | None = None
    time: str | None = None
    actor: str = "Shared"


class PushSubscribeRequest(BaseModel):
    scope: str = "Shared"
    subscription: dict[str, Any]


class PushUnsubscribeRequest(BaseModel):
    endpoint: str


class PushTestRequest(BaseModel):
    scope: str = "Shared"
    title: str = "Household Agent"
    body: str = "Notifications are working! Tap to open Next Actions."


class PushShareRequest(BaseModel):
    kind: Literal["task", "project"]
    id: str = Field(..., min_length=1, max_length=64)
    target_scope: str = Field(..., min_length=1, max_length=64)
    actor: str = ""
    note: str = Field(default="", max_length=240)


# ------------------------------------------------------------------
# Default OpenClaw runner
# ------------------------------------------------------------------


def _extract_reply_from_openclaw_json(raw: str) -> str:
    """Extract the assistant text reply from `openclaw agent --json` output."""
    text = raw.strip()
    if not text:
        return ""
    # Find the JSON object in stdout (skip any non-JSON preamble if present)
    start = text.find("{")
    if start != -1:
        try:
            parsed = json.loads(text[start:])
            # OpenClaw JSON response shapes vary slightly across versions; check common fields
            for key in ("reply", "text", "message", "output"):
                val = parsed.get(key)
                if isinstance(val, str) and val.strip():
                    return val.strip()
            result = parsed.get("result")
            if isinstance(result, dict):
                payloads = result.get("payloads")
                if isinstance(payloads, list):
                    parts = [
                        p.get("text", "")
                        for p in payloads
                        if isinstance(p, dict) and p.get("text")
                    ]
                    if parts:
                        return "\n\n".join(parts).strip()
                for key in ("reply", "text", "summary"):
                    val = result.get(key)
                    if isinstance(val, str) and val.strip():
                        return val.strip()
            payloads = parsed.get("payloads")
            if isinstance(payloads, list):
                parts = [
                    p.get("text", "")
                    for p in payloads
                    if isinstance(p, dict) and p.get("text")
                ]
                if parts:
                    return "\n\n".join(parts).strip()
        except json.JSONDecodeError:
            pass
    # Fallback: strip ANSI escape codes
    return re.sub(r"\x1b\[[0-9;]*[a-zA-Z]", "", text).strip()


async def default_openclaw_runner(message: str, sender: str) -> str:
    sender_clean = resolve_member(sender) or get_members()[0]
    session_key = f"agent:main:web-{sender_clean.lower()}"
    try:
        tz_name = HouseholdEngine().get_timezone(sender_clean)
        local_now = datetime.now(timezone.utc).astimezone(ZoneInfo(tz_name))
        tz_ctx = f" | TZ: {tz_name} | Local: {local_now.strftime('%Y-%m-%d %H:%M %Z')}"
    except Exception:
        tz_ctx = ""
    prompt = f"[Sender: {sender_clean}{tz_ctx}] {message}"
    openclaw_bin = os.environ.get("OPENCLAW_BIN", "openclaw")

    try:
        proc = await asyncio.create_subprocess_exec(
            openclaw_bin,
            "agent",
            "--agent",
            "main",
            "--session-key",
            session_key,
            "--json",
            "--message",
            prompt,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except FileNotFoundError as exc:
        raise RuntimeError(
            "AI Agent is not enabled in this environment (OpenClaw CLI not installed)."
        ) from exc
    try:
        stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=120.0)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()
        raise
    if proc.returncode != 0:
        err = stderr.decode("utf-8", errors="replace").strip() or stdout.decode(
            "utf-8", errors="replace"
        ).strip()
        raise RuntimeError(f"OpenClaw exited with code {proc.returncode}: {err}")
    reply = _extract_reply_from_openclaw_json(stdout.decode("utf-8", errors="replace"))
    return reply or "(No text reply returned)"


async def default_openclaw_resetter(sender: str) -> dict[str, Any]:
    sender_clean = resolve_member(sender) or get_members()[0]
    session_key = f"agent:main:web-{sender_clean.lower()}"
    openclaw_bin = os.environ.get("OPENCLAW_BIN", "openclaw")

    try:
        proc = await asyncio.create_subprocess_exec(
            openclaw_bin,
            "sessions",
            "delete",
            session_key,
            "--yes",
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except FileNotFoundError as exc:
        raise RuntimeError(
            "AI Agent is not enabled in this environment (OpenClaw CLI not installed)."
        ) from exc
    try:
        stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=30.0)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()
        raise
    if proc.returncode != 0:
        err = stderr.decode("utf-8", errors="replace").strip() or stdout.decode(
            "utf-8", errors="replace"
        ).strip()
        if "not found" not in err.lower() and "no session" not in err.lower():
            raise RuntimeError(f"OpenClaw session reset failed ({proc.returncode}): {err}")
    return {"sender": sender_clean, "session_key": session_key, "reset": True}


# ------------------------------------------------------------------
# FastAPI app factory
# ------------------------------------------------------------------


def create_app(
    *,
    db_path: Path | str | None = None,
    vapid_keys_path: Path | None = None,
    auth_path: Path | None = None,
    webhooks_path: Path | None = None,
    openclaw_runner: OpenClawRunner | None = None,
    openclaw_resetter: OpenClawResetter | None = None,
) -> FastAPI:
    created_cfg = bootstrap_config_from_env()
    if created_cfg:
        env_tz = (os.environ.get("HOUSEHOLD_TIMEZONE") or os.environ.get("TZ") or "").strip()
        if env_tz:
            try:
                HouseholdEngine(db_path=db_path).set_timezone(env_tz, actor="bootstrap")
            except ValueError:
                pass
    app = FastAPI(title="Household Next Actions", version="0.1.0")
    app.add_middleware(GZipMiddleware, minimum_size=500, compresslevel=6)
    runner = openclaw_runner or default_openclaw_runner
    resetter = openclaw_resetter or default_openclaw_resetter
    rate_limiter = LoginRateLimiter()
    webhook_rate_limiter = LoginRateLimiter(max_attempts=10, window_seconds=300)

    def _is_secure_request(request: Request) -> bool:
        if request.url.scheme == "https":
            return True
        client_host = request.client.host if request.client else None
        if is_trusted_proxy_ip(client_host):
            xfp = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
            return xfp == "https"
        return False

    def _set_session_cookie(response: Response, token: str, request: Request) -> None:
        response.set_cookie(
            key=SESSION_COOKIE_NAME,
            value=token,
            max_age=SESSION_TTL_SECONDS,
            httponly=True,
            samesite="lax",
            secure=_is_secure_request(request),
            path="/",
        )

    @app.middleware("http")
    async def auth_middleware(
        request: Request,
        call_next: Callable[[Request], Awaitable[Response]],
    ) -> Response:
        path = request.url.path
        if (
            not path.startswith("/api/")
            or path == "/api/health"
            or path == "/api/webhooks/geofency"
            or path.startswith("/api/auth/")
            or path == "/api/auth"
        ):
            return await call_next(request)
        try:
            if not is_auth_enabled(auth_path):
                return await call_next(request)
            cfg = load_auth_config(auth_path)
        except AuthConfigError:
            return JSONResponse(
                status_code=503,
                content={"detail": "Authentication configuration unavailable"},
            )
        if cfg is None:
            return await call_next(request)
        client_host = request.client.host if request.client else None
        bearer = extract_bearer_token(request.headers)
        if bearer is not None:
            matched_tok = verify_api_token(cfg, bearer)
            if matched_tok is not None:
                request.state.api_token = matched_tok
                return await call_next(request)
        if is_trusted_tailnet_request(cfg, request.headers, client_host=client_host):
            response = await call_next(request)
            valid, should_renew = verify_session_token(cfg, request.cookies.get(SESSION_COOKIE_NAME))
            if not valid or should_renew:
                _set_session_cookie(response, create_session_token(cfg), request)
            return response
        cookie = request.cookies.get(SESSION_COOKIE_NAME)
        valid, should_renew = verify_session_token(cfg, cookie)
        if not valid:
            return JSONResponse(
                status_code=401,
                content={"detail": "Authentication required"},
            )
        response = await call_next(request)
        if should_renew:
            _set_session_cookie(response, create_session_token(cfg), request)
        return response

    def get_engine() -> HouseholdEngine:
        return HouseholdEngine(db_path=db_path)

    def get_notifier() -> NotificationService:
        return NotificationService(db_path=db_path, keys_path=vapid_keys_path)

    # --- Optional Auth routes ---

    @app.get("/api/auth/status")
    def api_auth_status(request: Request) -> Response:
        try:
            enabled = is_auth_enabled(auth_path)
            if not enabled:
                return JSONResponse({
                    "enabled": False,
                    "authenticated": True,
                    "via_tailnet": False,
                    "trust_tailnet": False,
                })
            cfg = load_auth_config(auth_path) or {}
        except AuthConfigError:
            return JSONResponse(
                status_code=503,
                content={"detail": "Authentication configuration unavailable"},
            )
        client_host = request.client.host if request.client else None
        bearer = extract_bearer_token(request.headers)
        matched_tok = verify_api_token(cfg, bearer) if bearer is not None else None
        via_api_token = matched_tok is not None
        via_tailnet = is_trusted_tailnet_request(cfg, request.headers, client_host=client_host)
        valid, should_renew = verify_session_token(cfg, request.cookies.get(SESSION_COOKIE_NAME))
        authenticated = via_api_token or via_tailnet or valid
        resp = JSONResponse({
            "enabled": True,
            "authenticated": authenticated,
            "via_tailnet": via_tailnet,
            "via_api_token": via_api_token,
            "api_token_member": matched_tok.get("member") if matched_tok else None,
            "trust_tailnet": bool(cfg.get("trust_tailnet", False)),
        })
        if via_tailnet and not via_api_token and (not valid or should_renew):
            _set_session_cookie(resp, create_session_token(cfg), request)
        return resp

    @app.post("/api/auth/login")
    def api_auth_login(body: AuthLogin, request: Request) -> Response:
        if not is_auth_enabled(auth_path):
            return JSONResponse({"enabled": False, "authenticated": True})
        cfg = load_auth_config(auth_path) or {}
        client_host = request.client.host if request.client else None
        client_ip = extract_client_ip(request.headers, client_host)
        allowed, retry_after = rate_limiter.check_allowed(client_ip)
        if not allowed:
            return JSONResponse(
                status_code=429,
                content={"detail": f"Too many login attempts. Try again in {retry_after}s."},
                headers={"Retry-After": str(retry_after)},
            )
        candidate = (body.passphrase or body.token or "").strip()
        if not verify_passphrase(cfg, candidate):
            rate_limiter.record_failure(client_ip)
            return JSONResponse(
                status_code=401,
                content={"detail": "Invalid passphrase"},
            )
        rate_limiter.record_success(client_ip)
        resp = JSONResponse({"enabled": True, "authenticated": True})
        _set_session_cookie(resp, create_session_token(cfg), request)
        return resp

    @app.post("/api/auth/logout")
    def api_auth_logout(request: Request) -> Response:
        resp = JSONResponse({"ok": True})
        resp.delete_cookie(
            key=SESSION_COOKIE_NAME,
            path="/",
            httponly=True,
            samesite="lax",
            secure=_is_secure_request(request),
        )
        return resp

    @app.get("/api/docs/{slug}")
    def api_get_doc(slug: str) -> dict[str, Any]:
        entry = IN_APP_DOCS.get(slug)
        if not entry:
            raise HTTPException(status_code=404, detail=f"Unknown guide: {slug}")
        title, filename = entry
        doc_path = _find_doc_file(filename)
        if not doc_path:
            raise HTTPException(status_code=404, detail=f"Guide file not found: {filename}")
        return {
            "slug": slug,
            "title": title,
            "markdown": doc_path.read_text(encoding="utf-8"),
        }

    # --- Static & PWA routes ---

    @app.get("/", include_in_schema=False)
    async def index(request: Request) -> Response:
        html, etag = get_cached_index_html()
        if request.headers.get("if-none-match") == etag:
            return Response(status_code=304, headers={"ETag": etag, "Cache-Control": "no-cache"})
        return HTMLResponse(
            content=html,
            headers={"ETag": etag, "Cache-Control": "no-cache"},
        )

    @app.get("/manifest.webmanifest", include_in_schema=False)
    async def manifest() -> FileResponse:
        return FileResponse(
            STATIC_DIR / "manifest.webmanifest",
            media_type="application/manifest+json",
        )

    @app.get("/sw.js", include_in_schema=False)
    async def service_worker() -> FileResponse:
        return FileResponse(
            STATIC_DIR / "sw.js",
            media_type="application/javascript",
            headers={"Service-Worker-Allowed": "/"},
        )

    @app.get("/icon.svg", include_in_schema=False)
    async def icon() -> FileResponse:
        return FileResponse(STATIC_DIR / "icon.svg", media_type="image/svg+xml")

    @app.get("/apple-touch-icon.png", include_in_schema=False)
    async def apple_touch_icon() -> FileResponse:
        return FileResponse(STATIC_DIR / "apple-touch-icon.png", media_type="image/png")

    @app.get("/icon-192.png", include_in_schema=False)
    async def icon_192() -> FileResponse:
        return FileResponse(STATIC_DIR / "icon-192.png", media_type="image/png")

    @app.get("/icon-512.png", include_in_schema=False)
    async def icon_512() -> FileResponse:
        return FileResponse(STATIC_DIR / "icon-512.png", media_type="image/png")

    @app.get("/badge-96.png", include_in_schema=False)
    async def badge_96() -> FileResponse:
        return FileResponse(STATIC_DIR / "badge-96.png", media_type="image/png")

    @app.get("/favicon-32.png", include_in_schema=False)
    async def favicon_32() -> FileResponse:
        return FileResponse(STATIC_DIR / "favicon-32.png", media_type="image/png")

    @app.get("/favicon-64.png", include_in_schema=False)
    async def favicon_64() -> FileResponse:
        return FileResponse(STATIC_DIR / "favicon-64.png", media_type="image/png")

    @app.get("/favicon.ico", include_in_schema=False)
    async def favicon_ico() -> FileResponse:
        return FileResponse(STATIC_DIR / "favicon.ico", media_type="image/x-icon")

    # --- Health ---

    @app.get("/api/health")
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    def _public_base_url(request: Request) -> str:
        """Compute public base URL, honoring forwarded scheme/host only from trusted proxies."""
        client_host = request.client.host if request.client else None
        if is_trusted_proxy_ip(client_host):
            fwd_proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip()
            fwd_host = request.headers.get("x-forwarded-host", "").split(",")[0].strip()
            if fwd_proto and fwd_host:
                return f"{fwd_proto}://{fwd_host}".rstrip("/")
        return str(request.base_url).rstrip("/")

    @app.get("/api/config")
    def api_config() -> dict[str, Any]:
        return get_household_config()

    @app.get("/api/skill")
    def api_skill(request: Request, format: str = Query(default="markdown")) -> Response:
        """Dynamic HTTP REST API guide for external AI agents (auth-protected when auth is enabled)."""
        base_url = _public_base_url(request)
        cfg = get_household_config()
        if format.lower() == "json":
            return JSONResponse(build_http_skill_data(base_url=base_url, config=cfg))
        md = render_http_skill_markdown(base_url=base_url, config=cfg)
        return PlainTextResponse(md, media_type="text/markdown; charset=utf-8")

    @app.get("/llms.txt", include_in_schema=False)
    def llms_txt(request: Request) -> Response:
        """Standard agent discovery document (privacy-safe stub when auth is enabled and unauthenticated)."""
        base_url = _public_base_url(request)
        authenticated = True
        try:
            if is_auth_enabled(auth_path):
                auth_cfg = load_auth_config(auth_path) or {}
                client_host = request.client.host if request.client else None
                bearer = extract_bearer_token(request.headers)
                tok_ok = verify_api_token(auth_cfg, bearer) is not None if bearer else False
                tn_ok = is_trusted_tailnet_request(auth_cfg, request.headers, client_host=client_host)
                cookie_ok, _ = verify_session_token(auth_cfg, request.cookies.get(SESSION_COOKIE_NAME))
                authenticated = tok_ok or tn_ok or cookie_ok
        except AuthConfigError:
            authenticated = False
        if not authenticated:
            return PlainTextResponse(render_llms_txt_unauthenticated(base_url), media_type="text/plain; charset=utf-8")
        md = render_http_skill_markdown(base_url=base_url, config=get_household_config())
        return PlainTextResponse(md, media_type="text/plain; charset=utf-8")

    @app.get("/api/version")
    def api_version() -> dict[str, str]:
        return {"version": get_engine().state_version()}

    # --- Presence & Geofency Webhook ---

    def _extract_webhook_credentials(request: Request) -> tuple[str | None, str | None]:
        auth_header = request.headers.get("authorization", "").strip()
        if auth_header.lower().startswith("bearer "):
            tok = auth_header[7:].strip()
            if tok:
                return (tok, None)
        if auth_header.lower().startswith("basic "):
            encoded = auth_header[6:].strip()
            try:
                decoded = base64.b64decode(encoded, validate=True).decode("utf-8")
            except (binascii.Error, UnicodeDecodeError):
                return (None, None)
            if ":" not in decoded:
                return (None, None)
            username, password = decoded.split(":", 1)
            tok = password.strip()
            if tok:
                return (tok, username.strip() or None)
            return (None, None)
        header_tok = request.headers.get("x-webhook-token", "").strip()
        if header_tok:
            return (header_tok, None)
        query_tok = request.query_params.get("token", "").strip()
        return (query_tok or None, None)

    @app.get("/api/presence")
    def api_list_presence(
        member: str | None = Query(default=None),
        place: str | None = Query(default=None),
    ) -> list[dict[str, Any]]:
        return list_presence(member=member, place=place, db_path=db_path)

    @app.post("/api/presence")
    def api_set_presence(body: PresenceUpdate) -> dict[str, Any]:
        try:
            return set_manual_presence(
                body.member,
                body.place,
                present=body.present,
                expected_updated_at=body.expected_updated_at,
                db_path=db_path,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/webhooks/geofency")
    async def api_webhook_geofency(request: Request, background_tasks: BackgroundTasks) -> Response:
        client_ip = extract_client_ip(
            request.headers,
            request.client.host if request.client else None,
        )
        allowed, retry_after = webhook_rate_limiter.check_allowed(client_ip)
        if not allowed:
            return JSONResponse(
                status_code=429,
                content={"detail": "Too many failed webhook attempts."},
                headers={"Retry-After": str(retry_after)},
            )
        token, basic_username = _extract_webhook_credentials(request)
        member = verify_geofency_token(token, path=webhooks_path)
        if member is not None and basic_username:
            named_member = resolve_member(basic_username)
            if named_member is not None and named_member != member:
                member = None
        if member is None:
            webhook_rate_limiter.record_failure(client_ip)
            return JSONResponse(
                status_code=401,
                content={"detail": "Invalid or missing webhook token"},
            )
        webhook_rate_limiter.record_success(client_ip)

        raw_body = await request.body()
        if len(raw_body) > 16384:
            raise HTTPException(status_code=413, detail="Webhook payload too large.")

        content_type = request.headers.get("content-type", "").lower()
        payload: dict[str, Any] = {}
        if raw_body:
            if "application/json" in content_type or raw_body.lstrip().startswith(b"{"):
                try:
                    parsed_json = json.loads(raw_body.decode("utf-8"))
                except Exception as exc:
                    raise HTTPException(status_code=400, detail="Invalid JSON payload.") from exc
                if not isinstance(parsed_json, dict):
                    raise HTTPException(status_code=400, detail="Webhook JSON payload must be an object.")
                payload = parsed_json
            else:
                try:
                    form_data = parse_qs(raw_body.decode("utf-8"), keep_blank_values=False)
                except Exception as exc:
                    raise HTTPException(status_code=400, detail="Invalid form payload.") from exc
                payload = {k: vals[0] for k, vals in form_data.items() if vals}

        is_test_query = request.query_params.get("test", "").strip().lower() in ("1", "true", "yes")
        try:
            event = parse_geofency_event(payload, is_test_query=is_test_query)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        if event["is_test"]:
            result = record_presence_test(
                member,
                place=event["place"],
                source="geofency",
                device_date=event["device_date"],
                db_path=db_path,
            )
            return JSONResponse(status_code=200, content=result)

        saved = record_presence(
            member,
            event["place"],
            present=bool(event["present"]),
            source="geofency",
            device_date=event["device_date"],
            db_path=db_path,
        )
        targets = get_geofency_forward_targets(member, path=webhooks_path)
        if targets:
            background_tasks.add_task(
                forward_geofency_webhook,
                member,
                event["place"],
                event_action="enter" if event["present"] else "exit",
                raw_body=raw_body,
                content_type=request.headers.get("content-type", ""),
                targets=targets,
                db_path=db_path,
            )
        return JSONResponse(
            status_code=200,
            content={"ok": True, **saved, **({"forwarding": len(targets)} if targets else {})},
        )

    @app.get("/api/events")
    async def api_events(request: Request) -> StreamingResponse:
        async def event_stream() -> AsyncIterator[str]:
            last_version = await asyncio.to_thread(lambda: get_engine().state_version())
            yield f"event: connected\ndata: {json.dumps({'version': last_version})}\n\n"
            ticks_since_keepalive = 0
            while True:
                if await request.is_disconnected():
                    break
                await asyncio.sleep(1.5)
                current = await asyncio.to_thread(lambda: get_engine().state_version())
                if current != last_version:
                    last_version = current
                    ticks_since_keepalive = 0
                    yield f"event: update\ndata: {json.dumps({'version': current})}\n\n"
                else:
                    ticks_since_keepalive += 1
                    if ticks_since_keepalive >= 13:  # ~20s keepalive
                        ticks_since_keepalive = 0
                        yield ": keepalive\n\n"

        return StreamingResponse(
            event_stream(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    # --- Next Actions & Tasks ---

    @app.get("/api/next-actions")
    def api_next_actions(
        scope: str | None = Query(default=None),
        include_shared: bool = Query(default=False),
        project_id: str | None = Query(default=None),
        tag: str | None = Query(default=None),
    ) -> list[TaskDict]:
        return get_engine().next_actions(
            scope=scope,
            include_shared=include_shared,
            project_id=project_id,
            tag=tag,
        )

    @app.get("/api/tags")
    def api_list_tags(
        scope: str | None = Query(default=None),
        include_shared: bool = Query(default=True),
        include_done: bool = Query(default=False),
        sort: str = Query(default="count_desc"),
    ) -> list[dict[str, Any]]:
        return get_engine().list_tags(
            scope=scope,
            include_shared=include_shared,
            include_done=include_done,
            sort=sort,
        )

    @app.patch("/api/tags/{tag}")
    def api_rename_tag(tag: str, body: TagRename) -> dict[str, Any]:
        try:
            return get_engine().rename_tag(tag, body.new_tag, actor=body.actor)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.delete("/api/tags/{tag}")
    def api_delete_tag(
        tag: str,
        actor: str = Query(default="Shared"),
    ) -> dict[str, Any]:
        try:
            return get_engine().delete_tag(tag, actor=actor)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/api/tasks")
    def api_list_tasks(
        project_id: str | None = Query(default=None),
        scope: str | None = Query(default=None),
        include_shared: bool = Query(default=False),
        status: TaskStatus | None = Query(default=None),
        tag: str | None = Query(default=None),
        only_blocked: bool = Query(default=False),
    ) -> list[TaskDict]:
        return get_engine().list_tasks(
            project_id=project_id,
            scope=scope,
            include_shared=include_shared,
            status=status,
            tag=tag,
            only_blocked=only_blocked,
        )

    @app.post("/api/tasks", status_code=201)
    def api_create_task(body: TaskCreate) -> TaskDict:
        try:
            task = get_engine().create_task(
                body.title,
                project_id=body.project_id,
                scope=body.scope,
                description=body.description,
                priority=body.priority,
                place=body.place,
                due_at=body.due_at,
                defer_until=body.defer_until,
                recurrence=body.recurrence,
                remind_at=body.remind_at,
                checklist=body.checklist,
                checklist_ordered=body.checklist_ordered,
                tags=body.tags,
                metadata=body.metadata,
                client_request_id=body.client_request_id,
                actor=body.actor,
            )
        except (KeyError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        notify_task_assigned(get_notifier(), task, actor=body.actor, is_reassignment=False)
        return task

    @app.post("/api/tasks/graph", status_code=201)
    def api_create_task_graph(body: TaskGraphCreate) -> dict[str, Any]:
        try:
            res = get_engine().create_task_graph(
                body.title,
                project_id=body.project_id,
                scope=body.scope,
                description=body.description,
                priority=body.priority,
                place=body.place,
                due_at=body.due_at,
                defer_until=body.defer_until,
                recurrence=body.recurrence,
                remind_at=body.remind_at,
                checklist=body.checklist,
                checklist_ordered=body.checklist_ordered,
                tags=body.tags,
                metadata=body.metadata,
                blockers=body.blockers,
                client_request_id=body.client_request_id,
                actor=body.actor,
            )
        except (KeyError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if res.get("task") and not res.get("idempotent_replay"):
            notify_task_assigned(get_notifier(), res["task"], actor=body.actor, is_reassignment=False)
        return res

    @app.post("/api/tasks/{task_id}/complete")
    def api_complete_task(task_id: str, body: TaskComplete) -> CompleteTaskResult:
        try:
            kwargs: dict[str, Any] = {"actor": body.actor}
            if "expected_due_at" in body.model_fields_set:
                kwargs["expected_due_at"] = body.expected_due_at
            res = get_engine().complete_task(task_id, **kwargs)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        if res.get("newly_unblocked"):
            notify_tasks_unblocked_by_completion(
                get_notifier(),
                res["task"],
                res["newly_unblocked"],
                actor=body.actor,
            )
        return res

    @app.post("/api/tasks/{task_id}/reopen")
    def api_reopen_task(task_id: str, body: TaskComplete) -> dict[str, Any]:
        try:
            return get_engine().reopen_task(task_id, actor=body.actor)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.patch("/api/tasks/{task_id}")
    def api_update_task(task_id: str, body: TaskUpdate) -> TaskDict:
        engine = get_engine()
        prev_task = engine.get_task(task_id) if body.scope is not None else None
        try:
            updated = engine.update_task(
                task_id,
                title=body.title,
                description=body.description,
                project_id=body.project_id,
                clear_project=body.clear_project,
                scope=body.scope,
                status=body.status,
                priority=body.priority,
                place=body.place,
                clear_place=body.clear_place,
                due_at=body.due_at,
                clear_due_at=body.clear_due_at,
                defer_until=body.defer_until,
                clear_defer_until=body.clear_defer_until,
                recurrence=body.recurrence,
                clear_recurrence=body.clear_recurrence,
                remind_at=body.remind_at,
                clear_remind_at=body.clear_remind_at,
                checklist=body.checklist,
                checklist_ordered=body.checklist_ordered,
                tags=body.tags,
                metadata=body.metadata,
                expected_updated_at=body.expected_updated_at,
                actor=body.actor,
            )
        except ConflictError as exc:
            raise HTTPException(
                status_code=409,
                detail={
                    "message": str(exc),
                    "expected_updated_at": exc.expected_updated_at,
                    "actual_updated_at": exc.actual_updated_at,
                    "current": exc.current,
                },
            ) from exc
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if (
            body.scope is not None
            and prev_task is not None
            and str(prev_task.get("scope", "")).lower() != str(updated.get("scope", "")).lower()
        ):
            notify_task_assigned(get_notifier(), updated, actor=body.actor, is_reassignment=True)
        return updated

    @app.delete("/api/tasks/{task_id}")
    def api_delete_task(
        task_id: str,
        permanent: bool = Query(default=False),
        delete_downstream: bool = Query(default=False),
        actor: str = Query(default="Shared"),
    ) -> dict[str, Any]:
        try:
            return get_engine().delete_task(
                task_id,
                permanent=permanent,
                delete_downstream=delete_downstream,
                actor=actor,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.post("/api/tasks/{task_id}/restore")
    def api_restore_task(task_id: str, body: TaskComplete) -> dict[str, Any]:
        try:
            return get_engine().restore_task(task_id, actor=body.actor)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    # --- Projects ---

    @app.get("/api/projects")
    def api_list_projects(
        scope: str | None = Query(default=None),
        status: ProjectStatus | None = Query(default=None),
    ) -> list[ProjectDict]:
        return get_engine().list_projects(scope=scope, status=status)

    @app.post("/api/projects", status_code=201)
    def api_create_project(body: ProjectCreate) -> ProjectDict:
        try:
            return get_engine().create_project(
                body.title,
                scope=body.scope,
                description=body.description,
                status=body.status,
                priority=body.priority,
                place=body.place,
                due_at=body.due_at,
                defer_until=body.defer_until,
                recurrence=body.recurrence,
                tags=body.tags,
                metadata=body.metadata,
                actor=body.actor,
            )
        except (KeyError, ValueError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/api/projects/{project_id}/export")
    def api_export_project(
        project_id: str,
        include_completed: bool = Query(default=False),
        clean: bool = Query(default=True),
        download: bool = Query(default=False),
    ) -> Response:
        project = get_engine().get_project(project_id)
        if project is None:
            raise HTTPException(status_code=404, detail=f"Project not found: {project_id}")
        opts = ExportOptions(
            include_completed=include_completed,
            include_metadata=not clean,
            include_ids=not clean,
            include_frontmatter=not clean,
        )
        md = render_project_md(get_engine(), project, options=opts)
        headers: dict[str, str] = {}
        if download:
            filename = f"{slugify(project['title'])}.md"
            headers["Content-Disposition"] = f'attachment; filename="{filename}"'
        return PlainTextResponse(md, media_type="text/markdown; charset=utf-8", headers=headers)

    @app.post("/api/projects/{project_id}/move")
    def api_move_project(project_id: str, body: ProjectMove) -> dict[str, Any]:
        try:
            return get_engine().move_project_scope(
                project_id,
                body.new_scope,
                cascade_tasks=body.cascade_tasks,
                actor=body.actor,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.patch("/api/projects/{project_id}")
    def api_update_project(project_id: str, body: ProjectUpdate) -> ProjectDict:
        try:
            return get_engine().update_project(
                project_id,
                title=body.title,
                description=body.description,
                scope=body.scope,
                status=body.status,
                priority=body.priority,
                place=body.place,
                clear_place=body.clear_place,
                due_at=body.due_at,
                clear_due_at=body.clear_due_at,
                defer_until=body.defer_until,
                clear_defer_until=body.clear_defer_until,
                recurrence=body.recurrence,
                clear_recurrence=body.clear_recurrence,
                tags=body.tags,
                metadata=body.metadata,
                complete_open_tasks=body.complete_open_tasks,
                expected_updated_at=body.expected_updated_at,
                actor=body.actor,
            )
        except ConflictError as exc:
            raise HTTPException(
                status_code=409,
                detail={
                    "message": str(exc),
                    "expected_updated_at": exc.expected_updated_at,
                    "actual_updated_at": exc.actual_updated_at,
                    "current": exc.current,
                },
            ) from exc
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.delete("/api/projects/{project_id}")
    def api_delete_project(
        project_id: str,
        delete_tasks: bool = Query(default=False),
        permanent: bool = Query(default=False),
        actor: str = Query(default="Shared"),
    ) -> dict[str, Any]:
        try:
            return get_engine().delete_project(
                project_id,
                delete_tasks=delete_tasks,
                permanent=permanent,
                actor=actor,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.post("/api/projects/{project_id}/restore")
    def api_restore_project(
        project_id: str,
        restore_tasks: bool = Query(default=True),
        actor: str = Query(default="Shared"),
    ) -> dict[str, Any]:
        try:
            return get_engine().restore_project(
                project_id, restore_tasks=restore_tasks, actor=actor
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    # --- Trash ---

    @app.get("/api/trash")
    def api_list_trash() -> dict[str, Any]:
        return get_engine().list_trash()

    @app.post("/api/trash/empty")
    def api_empty_trash(body: TaskComplete) -> dict[str, Any]:
        return get_engine().empty_trash(actor=body.actor)

    # --- Activity Log ---

    @app.get("/api/activity")
    def api_list_activity(
        limit: int = Query(default=25, ge=1, le=500),
        before_id: int | None = Query(default=None),
        entity_type: str | None = Query(default=None),
        entity_id: str | None = Query(default=None),
        actor: str | None = Query(default=None),
        automations_only: bool = Query(default=False),
    ) -> list[ActivityEntry]:
        return get_engine().list_activity(
            limit=limit,
            before_id=before_id,
            entity_type=entity_type,
            entity_id=entity_id,
            actor=actor,
            automations_only=automations_only,
        )

    @app.get("/api/notifications")
    def api_list_notifications(
        scope: str | None = Query(default=None),
        limit: int = Query(default=30, ge=1, le=200),
        before_id: int | None = Query(default=None),
    ) -> list[dict[str, Any]]:
        return get_notifier().list_notifications(
            scope=scope,
            limit=limit,
            before_id=before_id,
        )

    # --- Settings (Timezone) ---

    @app.get("/api/settings/timezone")
    def api_get_timezones() -> dict[str, Any]:
        return get_engine().get_all_timezones()

    @app.post("/api/settings/timezone")
    def api_set_timezone(body: TimezoneUpdate) -> dict[str, Any]:
        try:
            return get_engine().set_timezone(
                body.timezone,
                scope=body.scope,
                set_default_if_unset=body.set_default_if_unset,
                actor=body.actor,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/api/settings/digest")
    def api_get_digest_settings(
        scope: str | None = Query(default=None),
    ) -> dict[str, Any]:
        eng = get_engine()
        if scope:
            try:
                return eng.get_digest_settings(scope)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
        return eng.get_all_digest_settings()

    @app.post("/api/settings/digest")
    def api_set_digest_settings(body: DigestSettingsUpdate) -> dict[str, Any]:
        try:
            return get_engine().set_digest_settings(
                body.scope,
                enabled=body.enabled,
                time=body.time,
                actor=body.actor,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    # --- Dependencies ---

    @app.post("/api/tasks/{task_id}/checklist")
    def api_apply_checklist_ops(
        task_id: str, body: ChecklistOpsRequest
    ) -> TaskDict:
        try:
            return get_engine().apply_checklist_ops(
                task_id, body.ops, actor=body.actor
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/tasks/{task_id}/explode-checklist", status_code=201)
    def api_explode_checklist(
        task_id: str, body: TaskComplete
    ) -> dict[str, Any]:
        try:
            return get_engine().explode_checklist(task_id, actor=body.actor)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/tasks/{task_id}/dependencies", status_code=201)
    def api_add_dependency(task_id: str, body: DependencyCreate) -> DependencyDict:
        try:
            return get_engine().add_dependency(
                task_id,
                body.dep_type,
                target_task_id=body.target_task_id,
                target_project_id=body.target_project_id,
                unlock_at=body.unlock_at,
                description=body.description,
                source_query=body.source_query,
                metadata=body.metadata,
                actor=body.actor,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/projects/{project_id}/dependencies", status_code=201)
    def api_add_project_dependency(project_id: str, body: DependencyCreate) -> DependencyDict:
        try:
            return get_engine().add_project_dependency(
                project_id,
                body.dep_type,
                target_task_id=body.target_task_id,
                target_project_id=body.target_project_id,
                unlock_at=body.unlock_at,
                description=body.description,
                source_query=body.source_query,
                metadata=body.metadata,
                actor=body.actor,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/dependencies/{dependency_id}/resolve")
    def api_resolve_dependency(
        dependency_id: str, body: DependencyResolve
    ) -> dict[str, Any]:
        try:
            return get_engine().resolve_dependency(
                dependency_id,
                status=body.status,
                satisfied_by=body.satisfied_by,
                note=body.note,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.patch("/api/dependencies/{dependency_id}")
    def api_update_dependency(
        dependency_id: str, body: DependencyUpdate
    ) -> DependencyDict:
        try:
            return get_engine().update_dependency(
                dependency_id,
                description=body.description,
                source_query=body.source_query,
                unlock_at=body.unlock_at,
                metadata=body.metadata,
                actor=body.actor,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    def _gmail_auth_entity_id(member: str | None) -> str:
        from household.warnings import gmail_auth_warning_key

        return gmail_auth_warning_key(member)

    def _latest_gmail_auth_row(member: str | None) -> tuple[str, str, str] | None:
        from household.warnings import latest_gmail_auth_row

        return latest_gmail_auth_row(get_engine(), member)

    def _record_gmail_auth_status(member: str | None, *, ok: bool, error: str | None = None) -> None:
        from household.db import connect
        from household.warnings import resolve_warning_tasks

        last = _latest_gmail_auth_row(member)
        last_action = last[0] if last else None
        if ok:
            if last_action != "auth_alert_sent":
                return
            action = "auth_recovered"
            details: dict[str, Any] = {"source": "test-query"}
        else:
            if last_action == "auth_alert_sent":
                return
            action = "auth_alert_sent"
            details = {"error": error or "Gmail OAuth failed", "source": "test-query"}
        now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        entity_id = _gmail_auth_entity_id(member)
        with connect(get_engine().db_path) as conn:
            conn.execute(
                "INSERT INTO activity_log (entity_type, entity_id, action, actor, details, created_at) "
                "VALUES ('system', ?, ?, 'gmail-web', ?, ?)",
                (entity_id, action, json.dumps(details, sort_keys=True), now_iso),
            )
        if ok:
            resolve_warning_tasks(
                get_engine(),
                entity_id,
                reason="Gmail access restored",
                actor="gmail-web",
            )

    @app.get("/api/warnings")
    def api_list_warnings(member: str | None = Query(default=None)) -> dict[str, Any]:
        """Return currently active system warnings (no external API calls)."""
        from household.warnings import list_active_warnings

        return {"warnings": list_active_warnings(get_engine(), member=member)}

    @app.post("/api/warnings/{warning_key:path}/track")
    def api_track_warning(warning_key: str, actor: str | None = Query(default=None)) -> dict[str, Any]:
        """Acknowledge an active system warning by creating or returning its linked task."""
        from household.warnings import track_warning_as_task

        try:
            return track_warning_as_task(
                get_engine(),
                warning_key,
                actor=(actor or "").strip() or "system-warning",
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.get("/api/gmail/health")
    def api_gmail_health() -> dict[str, Any]:
        """Return persistent Gmail OAuth failure alerts derived from activity_log (no Gmail API calls)."""
        from household.warnings import list_active_warnings

        errors = [
            {
                "member": w["member"],
                "error": w["detail"],
                "since": w["since"],
                "blocked_count": w["blocked_count"],
            }
            for w in list_active_warnings(get_engine())
            if w["kind"] == "gmail_auth"
        ]
        return {"errors": errors}

    @app.get("/api/gmail/test-query")
    def api_gmail_test_query(
        q: str = Query(..., min_length=1),
        max_results: int = Query(default=3, ge=1, le=10),
        member: str | None = Query(default=None),
    ) -> dict[str, Any]:
        """Run a strictly read-only Gmail search preview for testing email blocker queries."""
        resolved_member: str | None = member
        try:
            client = ReadOnlyGmailClient(member=member)
            resolved_member = client.member or member
            effective_q = build_effective_query(q, client.policy, apply_excludes=False)
            matches = client.search_messages(
                q, max_results=max_results, include_body=False, apply_excludes=False
            )
            _record_gmail_auth_status(resolved_member, ok=True)
            return {
                "query": q,
                "effective_query": effective_q,
                "member": client.member,
                "count": len(matches),
                "matches": [
                    {
                        "id": m.get("id", ""),
                        "subject": m.get("subject", "(no subject)"),
                        "from": m.get("from", ""),
                        "date": m.get("date", ""),
                    }
                    for m in matches
                ],
            }
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except GmailAuthError as exc:
            _record_gmail_auth_status(resolved_member, ok=False, error=str(exc))
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"Gmail query failed: {exc}") from exc

    # --- OpenClaw Natural Language Endpoint ---

    @app.post("/api/agent")
    async def api_agent(body: AgentMessage) -> dict[str, Any]:
        from household.warnings import record_agent_status

        try:
            reply = await runner(body.message, body.sender)
            record_agent_status(get_engine(), ok=True, sender=body.sender)
            return {"sender": body.sender, "reply": reply}
        except asyncio.TimeoutError as exc:
            record_agent_status(
                get_engine(), ok=False, error="OpenClaw timed out", sender=body.sender
            )
            raise HTTPException(status_code=504, detail="OpenClaw timed out") from exc
        except RuntimeError as exc:
            msg = str(exc)
            if "not enabled" in msg.lower():
                raise HTTPException(status_code=502, detail=msg) from exc
            record_agent_status(get_engine(), ok=False, error=msg, sender=body.sender)
            raise HTTPException(status_code=502, detail="Agent request failed") from exc
        except Exception as exc:
            record_agent_status(get_engine(), ok=False, error=str(exc), sender=body.sender)
            raise HTTPException(status_code=502, detail="Agent request failed") from exc

    @app.post("/api/agent/reset")
    async def api_agent_reset(body: AgentResetRequest) -> dict[str, Any]:
        try:
            return await resetter(body.sender)
        except Exception as exc:
            raise HTTPException(status_code=502, detail="Agent reset failed") from exc

    # --- Native Web Push (PWA) ---

    @app.get("/api/push/vapid-public-key")
    def api_vapid_key() -> dict[str, str]:
        return {"publicKey": get_notifier().public_key()}

    @app.post("/api/push/subscribe")
    def api_push_subscribe(
        body: PushSubscribeRequest, request: Request
    ) -> dict[str, Any]:
        try:
            ua = request.headers.get("user-agent", "")
            configured_subject = os.environ.get("HOUSEHOLD_VAPID_SUBJECT", "").strip()
            if configured_subject:
                update_vapid_subject(configured_subject, keys_path=vapid_keys_path)
            else:
                base_origin = str(request.base_url).rstrip("/")
                if base_origin.startswith("https://"):
                    update_vapid_subject(base_origin, keys_path=vapid_keys_path)
            return get_notifier().subscribe(body.scope, body.subscription, user_agent=ua)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/push/unsubscribe")
    def api_push_unsubscribe(body: PushUnsubscribeRequest) -> dict[str, Any]:
        removed = get_notifier().unsubscribe(body.endpoint)
        return {"removed": removed}

    @app.post("/api/push/test")
    def api_push_test(body: PushTestRequest) -> JSONResponse:
        res = get_notifier().send_push(body.title, body.body, scope=body.scope, url="/")
        return JSONResponse(res)

    @app.post("/api/push/share")
    def api_push_share(body: PushShareRequest) -> JSONResponse:
        item: dict[str, Any] | None
        if body.kind == "task":
            raw_task = get_engine().get_task(body.id)
            item = dict(raw_task) if raw_task is not None else None
        else:
            raw_proj = get_engine().get_project(body.id)
            item = dict(raw_proj) if raw_proj is not None else None
        if item is None:
            raise HTTPException(status_code=404, detail=f"{body.kind.title()} not found")

        actor_clean = resolve_member(body.actor) if body.actor.strip() else None
        sender_label = actor_clean or "Someone"
        shared_scope = get_shared_scope()
        target_raw = body.target_scope.strip()
        if shared_scope and target_raw.lower() == shared_scope.lower():
            targets = other_member_scopes(actor_clean) if actor_clean else list(get_members())
        else:
            matched_member = resolve_member(target_raw)
            if not matched_member:
                raise HTTPException(status_code=400, detail="Unknown household member")
            targets = [matched_member]

        if not targets:
            return JSONResponse(
                {
                    "ok": False,
                    "url": f"/?{body.kind}={quote(str(item['id']), safe='')}",
                    "targets": [],
                    "sent": 0,
                    "matched_devices": 0,
                    "errors": ["No recipient found"],
                },
                status_code=400,
            )

        item_label = (
            "list"
            if body.kind == "project" and item.get("status") == "list"
            else body.kind
        )
        is_self_open = (
            actor_clean is not None
            and len(targets) == 1
            and targets[0].lower() == actor_clean.lower()
            and not body.note.strip()
        )
        title = (
            f"Open {item_label} in Household"
            if is_self_open
            else f"{sender_label} shared a {item_label}"
        )
        item_title = str(item.get("title") or item_label.title())
        note_clean = body.note.strip()
        body_text = f"{item_title} — {note_clean}" if note_clean else item_title
        deep_url = f"/?{body.kind}={quote(str(item['id']), safe='')}"

        notifier = get_notifier()
        total_sent = 0
        total_matched = 0
        all_errors: list[str] = []
        for target in targets:
            res = notifier.send_push(
                title=title,
                body=body_text,
                scope=target,
                url=deep_url,
            )
            total_sent += int(res.get("sent") or 0)
            total_matched += int(res.get("matched_devices") or 0)
            errs = res.get("errors")
            if isinstance(errs, list):
                all_errors.extend(str(e) for e in errs)

        return JSONResponse(
            {
                "ok": total_sent > 0,
                "url": deep_url,
                "targets": targets,
                "sent": total_sent,
                "matched_devices": total_matched,
                "errors": all_errors,
            }
        )

    return app


app = create_app()


def main() -> None:
    bootstrap_config_from_env()
    host = os.environ.get("HOUSEHOLD_WEB_HOST", "127.0.0.1")
    port = int(os.environ.get("HOUSEHOLD_WEB_PORT", "8787"))
    uvicorn.run(
        "household.web:app",
        host=host,
        port=port,
        reload=False,
        # Keep request.client.host as the real TCP peer IP so household.auth's
        # trusted-proxy checks (is_trusted_proxy_ip / is_trusted_tailnet_request)
        # see 127.0.0.1 for local Tailscale Serve instead of the rewritten XFF IP.
        proxy_headers=False,
    )


if __name__ == "__main__":
    main()

# Household — System Architecture

A private, local-first household task, dependency, and personal agent system for 1..N household members, running on Linux, macOS, or Docker/NAS and accessible exclusively over Tailscale.

---

## 1. High-Level Architecture

```mermaid
flowchart TB
    subgraph Devices["Household Devices (Tailnet Only)"]
        IP1["Member 1 Phone (PWA)"]
        IP2["Member 2 Phone (PWA)"]
        CLI["Terminal (hh / openclaw)"]
    end

    subgraph Host["Host (Linux / macOS / Docker)"]
        TS["Tailscale Serve\nhttps://<host>.<tailnet>.ts.net"]
        WEB["FastAPI Web App (hh-web)\n127.0.0.1:8787 · LaunchAgent"]
        OC["OpenClaw Gateway\nws://127.0.0.1:18789 · LaunchAgent"]
        CRON["OpenClaw Zero-LLM Crons\nemail (15m) · reminders (5m)\nbriefing (5m) · backup (24h)"]
        MCP["Household MCP Server (hh-mcp)\nstdio"]
        DB[("SQLite (WAL)\ndata/household.db")]
        EXP["Markdown Exports\nexports/*.md"]
    end

    subgraph External["External APIs (Encrypted / Scoped)"]
        GEM["Google Gemini API\n4-hydrogen / 4-neon"]
        GMAIL["Gmail API\ngmail.readonly ONLY"]
        APNS["Apple APNs Web Push\nVAPID + ECDH"]
    end

    IP1 -->|HTTPS over Tailscale| TS
    IP2 -->|HTTPS over Tailscale| TS
    TS -->|proxy| WEB
    WEB -->|REST API| DB
    WEB -->|/api/agent| OC
    WEB -->|Web Push| APNS
    APNS -->|Encrypted Push| IP1
    APNS -->|Encrypted Push| IP2

    CLI --> DB
    CLI --> OC
    OC <-->|MCP stdio| MCP
    MCP --> DB
    MCP --> EXP
    MCP -->|Read-Only| GMAIL
    MCP -->|Web Push| APNS
    OC -->|LLM| GEM

    CRON -->|Read-Only Search| GMAIL
    CRON -->|Clear Blockers| DB
    CRON -->|Task Unblocked Alert| APNS
```

---

## 2. Core Components

### Local State & Dependency Engine (`db.py`, `engine.py`, `engine_helpers.py`, `presence.py`, `auth.py`)
- **Storage:** SQLite in WAL mode (`data/household.db`) with foreign keys and a 5s busy timeout so `hh-web`, `hh-mcp`, `hh` CLI, and the 15-minute cron monitor can safely read and write concurrently. Write paths that enforce optimistic concurrency or idempotency use `BEGIN IMMEDIATE` transactions, and a partial unique index (`idx_tasks_client_request_id` on `json_extract(metadata, '$.client_request_id')`) enforces idempotent offline task creation at the database layer.
- **Modular Helpers:** Pure stateless helpers (timezones, date/recurrence math, tag/checklist normalization, priority rules) live in `engine_helpers.py`; place-based presence and Geofency webhook logic live in `presence.py`; optional web authentication lives in `auth.py`.
- **Anti-Lock-In Schema:**
  - `projects`: `id` (sequential `p-1`, `p-2`, ... with ID-or-title lookup), `title`, `description`, `scope`, `status` (`active`, `list`, `on_hold`, `completed`), `priority`, `metadata` (JSON), timestamps, `deleted_at` (soft-delete Trash).
  - `tasks`: `id` (sequential `t-1`, `t-2`, ...), optional `project_id`, `title`, `description`, `scope`, `status`, `priority`, `due_at`, `defer_until`, `metadata` (JSON: notes, ordered/unordered checklists, `#tags`, recurrence, reminders, optional `place` override), timestamps, `deleted_at`.
  - `dependencies`: `id` (`d-1`, ...), `task_id`, `dep_type`, `target_task_id`, `unlock_at`, `description`, `source_query`, `status`, `satisfied_at`, `satisfied_by`, `metadata` (JSON).
  - `activity_log`: full audit trail of who (`<member>`, `openclaw`, `gmail-monitor`, `reminder-monitor`, `push`) changed what and when.
  - `push_subscriptions`: per-user Web Push endpoints and ECDH keys for PWA alerts.
  - `settings`: per-member IANA timezones and Morning Briefing preferences (`enabled`, `time`, `last_sent_date`).
  - `processed_emails`: per-member idempotent store of Gmail `message_id`s scanned by `hh monitor inbox`.
  - `member_presence`: `(member, place, present, source, updated_at)` tracking generic place-based presence without storing GPS coordinates.
  - `schema_migrations`: tracks incremental schema versions (currently `v10`).
- **Next Actions Evaluation:** A task appears in **Next** iff:
  1. `deleted_at` is `NULL` and `status` is `todo` or `in_progress`,
  2. its parent project (if any) is `active` (`list` projects hold non-todo collections like *To Watch* out of **Next**, **Blocked**, and **Morning Briefings**),
  3. `defer_until` is unset or in the past (evaluated in the member's IANA timezone), and
  4. every dependency is satisfied (`task` target is `done` or trashed, `date` `unlock_at <= now`, or `email`/`external` dependency is marked `satisfied`/`waived`).
- **Cycle Protection & Downstream Safety:** Adding a `task` dependency walks upstream dependencies and rejects cycles; deleting a blocking task warns about open downstream dependents (with optional cascade-to-Trash), and blockers visibly flag `project on hold` or `deleted` targets with 1-tap Waive.
- **Markdown Export (`exporter.py`) & Hot Backups (`backup.py`):** Renders `exports/index.md`, `exports/next-actions.md`, and `exports/projects/<title>.md` on demand, and `hh backup run` performs verified online SQLite hot backups into `data/backups/` with 14-day rotation.

### OpenClaw Integration (`mcp_server.py` + `~/.openclaw/`)
- **LLM Backend:** Default Google Gemini API (`google/gemini-4-hydrogen` primary, `google/gemini-4-neon` fallback), authenticated via `~/.openclaw/.env` (`GEMINI_API_KEY`). Household itself is model-agnostic — see [AGENT_INSTALL.md](AGENT_INSTALL.md#using-a-non-gemini-model-claude-openai-ollama-or-direct-mcp) for Claude, OpenAI, Ollama, existing OpenClaw installs, or direct MCP setups.
- **MCP Server (`household`):** Registered via `openclaw mcp set household` over stdio (`hh-mcp`), exposing tools covering projects, tasks, `#tags`, atomic checklists, dependencies, Trash/restore, scope moves, Markdown export, read-only Gmail search/read (with prompt-injection framing), blocker monitor runs, and Web Push notifications.
- **Interactive MCP vs. Local Python API:** OpenClaw stays sandboxed to MCP tools (`tools.profile = "minimal"`, no shell/filesystem access) to minimize prompt-injection blast radius during chat and email triage. For bulk imports or migrations, local scripts or coding agents can call `HouseholdEngine` directly in Python (`.venv/bin/python3`) using the same validated, `activity_log`-audited operations (see `hh skill --api`).
- **Sender-Aware Scoping:**
  - `data/household_config.json`, `~/.openclaw/workspace/USER.md`, and MCP instructions encode the household rules: requests from a member default to that member's personal scope, unspecified CLI runs default to `Shared`, and `Shared` is used whenever explicitly stated.
  - Web UI `/api/agent` isolates conversations into separate OpenClaw session keys (`agent:main:web-<member>`) and prefixes `[Sender: <name>]`.

### "Next Actions" Web Dashboard & Mobile PWA (`web.py`, `static/`)
- **Minimal Stack:** FastAPI + modular TypeScript/CSS/HTML (`src/household/static/ui/`, compiled via `esbuild` and assembled in memory with `ETag` caching by `ui.py`) with zero external CDN requests (**Next** with **By Task / By Project** toggle and **Browse** hub tabs, inline header **Search** bar with `#tag` / **Who** / **Include done** filters, **Upcoming / Blocked / No project / Done** views, floating `+` button, Detailed/Compact list density, ordered/unordered checklists, Past Alerts, Trash, and Developer/Event Log sheet). Dynamic TS templates use a leaf `api.ts` client and delegated `data-action` listeners (`delegated-actions.ts`) with no inline JS-in-HTML event strings.
- **Tests & CI:** Python tests (`pytest`) + `mypy`, native Node TypeScript tests (`npm test` via `node --test tests/ts/*.test.ts`), `npm run check`, UI assembly checks, and a Docker `core` smoke test all run automatically in `.github/workflows/ci.yml`.
- **PWA + Native Web Push (`notifications.py`, `sw.js`, `manifest.webmanifest`):**
  - Served over Tailscale Serve HTTPS (`https://<host>.<tailnet>.ts.net`), enabling iOS Home Screen installation and native lock-screen Web Push alerts (plus desktop browser push).
  - Tapping a push notification opens directly into the Household PWA (one-app experience for alerts + replies).
  - Per-device member identity, push alerts, per-member Morning Briefing settings, and the optional **Location / Places** UI toggle live under **⚙ Preferences** (`localStorage` + `/api/settings/digest` + `/api/presence`).
  - Optional Geofency webhook (`POST /api/webhooks/geofency`) authenticates via per-member SHA-256 token digests stored in `data/webhooks.json` (`0600`), supports HTTP Basic Auth / `Bearer` / `X-Webhook-Token` / `?token=`, rate-limits invalid attempts, discards GPS/Wi-Fi metadata immediately, and logs transitions to `activity_log`.

### Strictly Read-Only Gmail & Automated Blocker Monitor (`gmail_client.py`, `monitor.py`)
- **Two-Layer Read-Only Safety:**
  1. OAuth token requests `https://www.googleapis.com/auth/gmail.readonly` **only** (Google's API physically blocks send/delete/modify calls).
  2. Code exposes only search/read methods and applies an optional `data/gmail_policy.json` (`base_query: "in:inbox"`, `max_results`, `exclude_queries`).
- **Zero-Token Cron Monitors:** Four OpenClaw command jobs run locally with zero LLM tokens:
  - `hh monitor run` (15m) — checks pending `email` dependencies (auto-filtered to `after:<blocker_created_at>`), clears matched blockers with Gmail metadata, and pushes a task-unblocked alert.
  - `hh monitor reminders` (5m) — fires timezone-aware `remind_at` alerts and 24h `due_soon` alerts (for members with Morning Briefing off).
  - `hh monitor digest` (5m) — sends each member's configurable local-time **Morning Briefing** (Due → New Today → High → Tomorrow, skipping quiet days).
  - `hh backup run --keep 14` (24h) — takes a verified hot SQLite backup in `data/backups/` with 14-day rotation.
- **OAuth Health Check & 7-Day Expiry Protection:** Every `hh monitor run` proactively verifies Gmail OAuth credentials (even when there are 0 pending email blockers). If token refresh fails (`GmailAuthError`), it sends a deduplicated **"Gmail Re-Auth Needed"** push alert (at most once per 24 hours, resetting automatically once `hh gmail auth` succeeds) so monitoring never fails silently.
  - *Avoiding Google's 7-day token expiry:* Google Cloud OAuth apps left in **"Testing"** publishing status expire refresh tokens after 7 days. For a personal Gmail account, switch the OAuth consent screen to **"In production"** in Google Cloud Console (no Google verification is required for personal use—just click *Advanced → Continue* once during `hh gmail auth`) so refresh tokens remain long-lived.

---

## 3. Security & Privacy Model
| Surface | Protection |
| :--- | :--- |
| **Network** | `hh-web` binds `127.0.0.1:8787` only; exposed privately to your Tailscale tailnet via `tailscale serve` (or optionally over `tailscale funnel` when lightweight web auth is enabled). |
| **Web Auth (Optional)** | Disabled by default. When enabled (`hh web auth enable`), stores only a salted `scrypt` hash + HMAC signing secret in `data/web_auth.json` (written atomically at mode `0600` via `write_private_file()`), fails closed with HTTP `503` if unreadable/corrupt, issues `HttpOnly; SameSite=Lax; Secure` sliding session cookies, runs uvicorn with `proxy_headers=False` so trusted-proxy checks (`127.0.0.1`/`::1` or `HOUSEHOLD_TRUSTED_PROXIES`) see the real TCP peer IP, rate-limits `/api/auth/login` using the rightmost untrusted `X-Forwarded-For` hop, and optionally trusts verified non-Funnel Tailscale peers (`--trust-tailnet`). |
| **Gmail** | `gmail.readonly` OAuth scope only; credentials and tokens written atomically with `0600` permissions via `write_private_file()` and excluded by `.gitignore`. |
| **Push Alerts** | End-to-end encrypted (RFC 8291 ECDH + VAPID) between your host and Apple APNs / Android FCM; VAPID private key stored in `data/vapid_keys.json` (`0600`, written atomically). Subscription endpoints are validated on both subscribe and send (`https://`, port `443`, resolving only to public/global IPs) to prevent SSRF. |
| **Version Control** | `.gitignore` excludes `data/*.db*`, `data/backups/`, `data/household_config.json`, `data/vapid_keys.json`, `data/web_auth.json`, `data/gmail_*.json`, `ops/`, `.venv/`, and `exports/`. |

---

## 4. Runtime Services & Operations
- **OpenClaw Gateway:** LaunchAgent `ai.openclaw.gateway` (`openclaw status`, `openclaw gateway restart`, `openclaw logs --limit 40`).
- **Household Web Dashboard:** LaunchAgent `com.household.web` (`launchctl kickstart -k "gui/$(id -u)/com.household.web"`, logs at `~/Library/Logs/household-web.log`).
- **Tailscale Serve:** Persists across sleep, Wi-Fi changes, and reboots (`/Applications/Tailscale.app/Contents/MacOS/Tailscale serve status`).
- **Automated setup:** See [INSTALL.md](INSTALL.md) (hub + shared setup), [INSTALL-DOCKER.md](INSTALL-DOCKER.md) for Docker / Synology NAS, or [INSTALL-NATIVE.md](INSTALL-NATIVE.md) (`.venv/bin/hh init` + `.venv/bin/hh web start`) for native Linux and macOS host setup.

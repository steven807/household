# AGENTS.md — Coding Agent Guide for `Household`

This file gives AI coding sessions full context on the project's architecture, conventions, and operational commands. *(If `ops/AGENTS.local.md` exists locally, read it too for host-specific deployment notes.)*

## 1. Project Goals & Context
- **What this is:** A private, local-first household task, dependency, and personal agent system for 1..N household members (CLI + zero-CDN PWA + OpenClaw MCP agent).
- **Overview:** See [docs/OVERVIEW.md](docs/OVERVIEW.md).
- **Architecture:** See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the system diagram, data model, and runtime services.
- **Installation & Gotchas:** See [docs/INSTALL.md](docs/INSTALL.md) for setup instructions (`hh init`) and known OpenClaw/Gmail/APNs glitches.

## 2. Hard Conventions & Invariants

### Version Control (`jj`)
- This repo uses **Jujutsu (`jj`)** (git-colocated).
- **Commit after every change** using:
  ```zsh
  jj --no-pager commit -m "<clear description>"
  ```
- Never commit anything under `data/` (`household.db`, `household_config.json`, `backups/`, `vapid_keys.json`, `gmail_*.json`), `ops/`, or `exports/`.

### Household Scopes & Sender Attribution
- Members are configured exclusively in `data/household_config.json` (e.g., `{"members": ["Alice", "Bob"], "admin": "Alice"}`); `"Shared"` is always built-in (`SHARED_SCOPE = "Shared"`). Never hardcode member names or fallbacks in `src/` or `tests/`.
- **Projects and tasks have independent scopes** (e.g., a `Shared` project can have tasks assigned to individual members).
- **Default scope rule:**
  - Requests from an identified member (Web UI, MCP, or `--actor <member>`) → default scope is that member.
  - Unspecified CLI (`hh`) calls without `--actor`/`--scope` → default actor and scope is `Shared`.
  - System/admin alerts (e.g., Gmail OAuth re-auth) → routed to `admin`.
- Moving a project between scopes uses `move_project_scope` (`cascade_tasks`: `"none"`, `"matching"`, or `"all"`).

### Privacy & Security Guardrails
- **Gmail is STRICTLY read-only:** `READONLY_SCOPES = ["https://www.googleapis.com/auth/gmail.readonly"]`. Never add send, delete, trash, or label-modifying methods to `gmail_client.py` or `mcp_server.py`.
- **Network exposure is Tailscale-only:** `hh-web` binds strictly to `127.0.0.1:8787` and is exposed over HTTPS only via `tailscale serve --bg 8787`.
- **Push notifications:** Native PWA Web Push (`pywebpush` + `Vapid.from_pem`; VAPID subject must be a valid HTTPS origin like `https://<host>.<tailnet>.ts.net`, NOT `@localhost` or `.example`, which Apple APNs rejects with `403 BadJwtToken`).
- **Schema extensibility:** Keep `scope`, `status`, and `dep_type` as unconstrained `TEXT` columns and store experimental/domain-specific fields in JSON `metadata` columns before promoting them via `schema_migrations`.

## 3. Codebase Layout
- `src/household/config.py` — paths (`HOUSEHOLD_HOME`, `HOUSEHOLD_DB_PATH`, `HOUSEHOLD_EXPORT_DIR`) and file-based member/admin config (`data/household_config.json`, built-in `SHARED_SCOPE`).
- `src/household/db.py` — SQLite WAL connection, schema, and `schema_migrations` (currently v4).
- `src/household/engine.py` — `HouseholdEngine`: CRUD, `#tags`, ordered/unordered atomic checklists, soft-delete Trash, stale-edit conflict checks, per-member timezones, cycle detection, `next_actions()`, `complete_task()`, `move_project_scope()`, dependency evaluation.
- `src/household/exporter.py` — customizable Markdown exporter (`exports/index.md`, `exports/next-actions.md`, `exports/projects/<title>.md`).
- `src/household/backup.py` — online SQLite hot backups, `PRAGMA integrity_check`, rotation (`data/backups/`), and restore.
- `src/household/init_wizard.py` — `hh init` onboarding wizard and LaunchAgent / systemd unit renderers.
- `src/household/cli.py` — `hh` CLI (`init`, `next`, `project`, `task`, `checklist`, `dep`, `trash`, `activity`, `tz`, `export`, `gmail`, `monitor`, `backup`, `web`).
- `src/household/mcp_server.py` — `hh-mcp` stdio MCP server (`mcp` v2 `MCPServer`) registered in OpenClaw as `household`.
- `src/household/types.py` — shared `TypedDict` domain models (`TaskDict`, `ProjectDict`, `DependencyDict`, `ChecklistItem`, `RecurrenceDict`, etc.).
- `src/household/notifications.py` — VAPID key management, cross-user push helpers, and Apple/browser Web Push delivery (logged to `activity_log`).
- `src/household/web.py` + `src/household/static/` — `hh-web` FastAPI server and zero-CDN PWA (`index.html`, `manifest.webmanifest`, `sw.js`, `icon.svg`).
- `src/household/gmail_client.py` — strictly read-only Gmail API client + query policy + prompt-injection framing.
- `src/household/monitor.py` — automated email blocker checker, task reminders, and per-member Morning Briefing push digest.
- `deploy/` — `com.household.web.plist` (macOS LaunchAgent template), `household-web.service` (Linux systemd user unit template), `household_config.example.json`.
- `tests/` — pytest suite (`conftest.py`, `test_engine.py`, `test_web.py`, `test_monitor.py`, `test_cli.py`, `test_mcp.py`).

## 4. Common Dev & Ops Commands
```zsh
# Run full test suite & static type checker (fast, uses isolated tmp SQLite DBs & config)
.venv/bin/pytest -v
.venv/bin/mypy src tests

# Manage background hh-web service (macOS launchd / Linux systemd; HTML/JS edits reload without restart)
.venv/bin/hh web status
.venv/bin/hh web restart
.venv/bin/hh web stop
.venv/bin/hh web start
.venv/bin/hh web logs

# Reload OpenClaw MCP tools after editing mcp_server.py
openclaw gateway restart

# Inspect logs
.venv/bin/hh web logs -n 40
openclaw logs --limit 40
```

## 5. Managing OpenClaw for Household
- **API key & billing:** OpenClaw reads `GEMINI_API_KEY` from `~/.openclaw/.env` (`0600`). Use a **Tier 1 paid** Google AI Studio API key with a monthly spend cap at `https://ai.studio/spend`. After rotating the key in `~/.openclaw/.env`, run `openclaw gateway restart`.
- **Sessions & token hygiene:**
  - The PWA maintains separate sessions per member: `agent:main:web-<member>`.
  - Tapping **Clear** in the PWA Agent sheet calls `POST /api/agent/reset` (`openclaw sessions delete agent:main:web-<sender> --yes`).
- **Cron jobs & cost guardrails:**
  - `Email blocker monitor` (15m → `hh monitor run`), `Task reminders` (5m → `hh monitor reminders`), `Morning briefing` (5m → `hh monitor digest`), and `Daily SQLite backup` (24h → `hh backup run --keep 14`) are **zero-LLM command jobs**.
  - Keep OpenClaw's built-in `Proactive check (main)` cron **disabled** (`openclaw cron list --all` / `openclaw cron disable <id>`).
- **Tool profile & cost/security hygiene:** Keep OpenClaw on `tools.profile = "minimal"` with `tools.alsoAllow = ["household__*", "web_search"]` (cuts per-call input tokens by ~70% and removes shell/filesystem access from the Household agent).
- **MCP updates:** After changing tool signatures or adding tools in `src/household/mcp_server.py`, run `openclaw gateway restart`.

# AGENTS.md — Coding Agent Guide for `Household`

This file gives AI coding sessions repository-specific context, code invariants, and dev commands.

> **Local ops:** If `ops/AGENTS.local.md` exists, you **must** read it before finishing any code or UI change — it defines the local VCS and deployment workflow.

> **Agent Skill (`hh skill`):** Run `.venv/bin/hh skill` (or `.venv/bin/hh --json skill`) for CLI commands, household scopes & sender-attribution rules, live member config, privacy/Tailscale/VAPID guardrails, `hh web` service management, and zero-LLM monitor/backup jobs. Do not duplicate that information here.

## 1. Project Goals & Context
- **What this is:** A private, local-first household task, dependency, and personal agent system for 1..N household members (CLI + zero-CDN PWA + OpenClaw MCP agent).
- **Overview:** See [docs/OVERVIEW.md](docs/OVERVIEW.md).
- **Architecture:** See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the system diagram, data model, and runtime services.
- **Installation & Gotchas:** See [docs/INSTALL.md](docs/INSTALL.md) (hub + shared Gmail/PWA/gotchas), [docs/INSTALL-DOCKER.md](docs/INSTALL-DOCKER.md) (Docker/NAS), and [docs/INSTALL-NATIVE.md](docs/INSTALL-NATIVE.md) (native Linux/macOS + `hh init`).

## 2. Hard Conventions & Invariants

### Version Control
- Never commit anything under `data/` (`household.db`, `household_config.json`, `backups/`, `vapid_keys.json`, `gmail_*.json`), `ops/`, or `exports/`.

### Code & Data Invariants
- **No hardcoded members:** Never hardcode member names or fallbacks in `src/` or `tests/` — read them via `household.config` (`data/household_config.json`; built-in `SHARED_SCOPE = "Shared"`).
- **Gmail read-only guardrail:** Never add send, delete, trash, or label-modifying methods to `gmail_client.py` or `mcp_server.py` (`READONLY_SCOPES = ["https://www.googleapis.com/auth/gmail.readonly"]`).
- **Schema extensibility:** Keep `scope`, `status`, and `dep_type` as unconstrained `TEXT` columns and store experimental/domain-specific fields in JSON `metadata` columns before promoting them via `schema_migrations`.
- **Keep `hh skill` in sync:** Whenever adding or changing `hh` CLI commands or operational rules, update `src/household/skill.py`.
- **Documentation perspective:** Write user-facing docs (`README.md`, `docs/*.md`) from the point of view of someone who has never seen Household before. Give features and concepts weight proportional to their importance and distinctiveness — never overemphasize items simply because they were added or changed recently.

## 3. Codebase Layout
- `src/household/config.py` — paths (`HOUSEHOLD_HOME`, `HOUSEHOLD_DB_PATH`, `HOUSEHOLD_EXPORT_DIR`) and file-based member/admin config (`data/household_config.json`, built-in `SHARED_SCOPE`).
- `src/household/db.py` — SQLite WAL connection, schema, and `schema_migrations` (currently v5).
- `src/household/engine.py` — `HouseholdEngine`: CRUD, `#tags`, ordered/unordered atomic checklists, soft-delete Trash, stale-edit conflict checks, per-member timezones, cycle detection, `next_actions()`, `complete_task()`, `move_project_scope()`, dependency evaluation.
- `src/household/exporter.py` — customizable Markdown exporter (`exports/index.md`, `exports/next-actions.md`, `exports/projects/<title>.md`).
- `src/household/backup.py` — online SQLite hot backups, `PRAGMA integrity_check`, rotation (`data/backups/`), and restore.
- `src/household/init_wizard.py` — `hh init` onboarding wizard and LaunchAgent / systemd unit renderers.
- `src/household/cli.py` — `hh` CLI (`init`, `next`, `project`, `task`, `checklist`, `dep`, `trash`, `activity`, `tz`, `export`, `gmail`, `monitor`, `backup`, `web`, `skill`).
- `src/household/skill.py` — agent skill reference generator (`hh skill` / `hh --json skill`).
- `src/household/mcp_server.py` — `hh-mcp` stdio MCP server (`mcp` v2 `MCPServer`) registered in OpenClaw as `household`.
- `src/household/types.py` — shared `TypedDict` domain models (`TaskDict`, `ProjectDict`, `DependencyDict`, `ChecklistItem`, `RecurrenceDict`, etc.).
- `src/household/notifications.py` — VAPID key management, cross-user push helpers, and Apple/browser Web Push delivery (logged to `activity_log`).
- `src/household/ui.py` — PWA HTML assembler (stitches `src/household/static/ui/` in memory with mtime caching + `ETag`; CLI `python -m household.ui --check [--build] [--output ...]`).
- `src/household/web.py` + `src/household/static/` — `hh-web` FastAPI server and zero-CDN PWA (`ui/ts/*.ts` strict TypeScript sources compiled to `ui/dist/app.js` via `esbuild`, `ui/styles/*.css`, `ui/body.html`, `manifest.webmanifest`, `sw.js`, `icon.svg`).
- `src/household/gmail_client.py` — strictly read-only Gmail API client + query policy + prompt-injection framing.
- `src/household/monitor.py` — automated email blocker checker, task reminders, and per-member Morning Briefing push digest.
- `deploy/` — `com.household.web.plist` (macOS LaunchAgent template), `household-web.service` (Linux systemd user unit template), `household_config.example.json`.
- `tests/` — pytest suite (`conftest.py`, `test_engine.py`, `test_web.py`, `test_monitor.py`, `test_cli.py`, `test_mcp.py`).

## 4. Common Dev Commands
```zsh
# Run full test suite & static type checkers (fast, uses isolated tmp SQLite DBs & config)
.venv/bin/pytest -v
.venv/bin/mypy src tests

# Type-check & rebuild the TypeScript PWA bundle after editing src/household/static/ui/ts/*.ts
npm run check          # runs `tsc --noEmit` + `esbuild` -> src/household/static/ui/dist/app.js

# Reload OpenClaw MCP tools after editing mcp_server.py, or inspect OpenClaw logs
openclaw gateway restart
openclaw logs --limit 40
```
*(For `hh web`, `hh monitor`, `hh backup`, and all other `hh` CLI commands, run `.venv/bin/hh skill`. Note: CSS/HTML edits and rebuilt `dist/app.js` in `src/household/static/ui/` reload without restarting `hh-web`.)*

## 5. Managing OpenClaw for Household
- **API key & billing:** OpenClaw reads `GEMINI_API_KEY` from `~/.openclaw/.env` (`0600`). Use a **Tier 1 paid** Google AI Studio API key with a monthly spend cap at `https://ai.studio/spend`. After rotating the key in `~/.openclaw/.env`, run `openclaw gateway restart`.
- **Sessions & token hygiene:**
  - The PWA maintains separate sessions per member: `agent:main:web-<member>`.
  - Tapping **Clear** in the PWA Agent sheet calls `POST /api/agent/reset` (`openclaw sessions delete agent:main:web-<sender> --yes`).
- **Cron jobs & cost guardrails:** Keep OpenClaw's built-in `Proactive check (main)` cron **disabled** (`openclaw cron list --all` / `openclaw cron disable <id>`). The Household cron jobs listed in `hh skill` are zero-LLM command jobs.
- **Tool profile & cost/security hygiene:** Keep OpenClaw on `tools.profile = "minimal"` with `tools.alsoAllow = ["household__*", "web_search"]` (cuts per-call input tokens by ~70% and removes shell/filesystem access from the Household agent).
- **MCP updates:** After changing tool signatures or adding tools in `src/household/mcp_server.py`, run `openclaw gateway restart`.

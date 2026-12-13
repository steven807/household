# AGENTS.md — Coding Agent Guide for `Household`

This file gives AI coding sessions repository-specific context, code invariants, and dev commands. *(If `ops/AGENTS.local.md` exists locally, read it too for host-specific deployment notes.)*

> **Agent Skill (`hh skill`):** Run `.venv/bin/hh skill` (or `.venv/bin/hh --json skill`) for CLI commands, household scopes & sender-attribution rules, live member config, privacy/Tailscale/VAPID guardrails, `hh web` service management, and zero-LLM monitor/backup jobs. Do not duplicate that information here.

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

### Code & Data Invariants
- **No hardcoded members:** Never hardcode member names or fallbacks in `src/` or `tests/` — read them via `household.config` (`data/household_config.json`; built-in `SHARED_SCOPE = "Shared"`).
- **Gmail read-only guardrail:** Never add send, delete, trash, or label-modifying methods to `gmail_client.py` or `mcp_server.py` (`READONLY_SCOPES = ["https://www.googleapis.com/auth/gmail.readonly"]`).
- **Schema extensibility:** Keep `scope`, `status`, and `dep_type` as unconstrained `TEXT` columns and store experimental/domain-specific fields in JSON `metadata` columns before promoting them via `schema_migrations`.
- **Keep `hh skill` in sync:** Whenever adding or changing `hh` CLI commands or operational rules, update `src/household/skill.py`.

## 3. Codebase Layout
- `src/household/config.py` — paths (`HOUSEHOLD_HOME`, `HOUSEHOLD_DB_PATH`, `HOUSEHOLD_EXPORT_DIR`) and file-based member/admin config (`data/household_config.json`, built-in `SHARED_SCOPE`).
- `src/household/db.py` — SQLite WAL connection, schema, and `schema_migrations` (currently v4).
- `src/household/engine.py` — `HouseholdEngine`: CRUD, `#tags`, ordered/unordered atomic checklists, soft-delete Trash, stale-edit conflict checks, per-member timezones, cycle detection, `next_actions()`, `complete_task()`, `move_project_scope()`, dependency evaluation.
- `src/household/exporter.py` — customizable Markdown exporter (`exports/index.md`, `exports/next-actions.md`, `exports/projects/<title>.md`).
- `src/household/backup.py` — online SQLite hot backups, `PRAGMA integrity_check`, rotation (`data/backups/`), and restore.
- `src/household/init_wizard.py` — `hh init` onboarding wizard and LaunchAgent / systemd unit renderers.
- `src/household/cli.py` — `hh` CLI (`init`, `next`, `project`, `task`, `checklist`, `dep`, `trash`, `activity`, `tz`, `export`, `gmail`, `monitor`, `backup`, `web`, `skill`).
- `src/household/skill.py` — agent skill reference generator (`hh skill` / `hh --json skill`).
- `src/household/mcp_server.py` — `hh-mcp` stdio MCP server (`mcp` v2 `MCPServer`) registered in OpenClaw as `household`.
- `src/household/types.py` — shared `TypedDict` domain models (`TaskDict`, `ProjectDict`, `DependencyDict`, `ChecklistItem`, `RecurrenceDict`, etc.).
- `src/household/notifications.py` — VAPID key management, cross-user push helpers, and Apple/browser Web Push delivery (logged to `activity_log`).
- `src/household/web.py` + `src/household/static/` — `hh-web` FastAPI server and zero-CDN PWA (`index.html`, `manifest.webmanifest`, `sw.js`, `icon.svg`).
- `src/household/gmail_client.py` — strictly read-only Gmail API client + query policy + prompt-injection framing.
- `src/household/monitor.py` — automated email blocker checker, task reminders, and per-member Morning Briefing push digest.
- `deploy/` — `com.household.web.plist` (macOS LaunchAgent template), `household-web.service` (Linux systemd user unit template), `household_config.example.json`.
- `tests/` — pytest suite (`conftest.py`, `test_engine.py`, `test_web.py`, `test_monitor.py`, `test_cli.py`, `test_mcp.py`).

## 4. Common Dev Commands & Deployment
```zsh
# Run full test suite & static type checker (fast, uses isolated tmp SQLite DBs & config)
.venv/bin/pytest -v
.venv/bin/mypy src tests

# Reload OpenClaw MCP tools after editing mcp_server.py, or inspect OpenClaw logs
openclaw gateway restart
openclaw logs --limit 40
```
*(For `hh web`, `hh monitor`, `hh backup`, and all other `hh` CLI commands, run `.venv/bin/hh skill`. Note: HTML/JS edits in `src/household/static/` reload without restarting `hh-web`.)*

### Deploying & Publishing (Two Parts)
After tests pass and changes are committed with `jj`:
1. **Push to GitHub (`jj`):** Advance `main` to the committed revision and push:
   ```zsh
   jj --no-pager bookmark set main -r @-
   jj --no-pager git push --bookmark main
   ```
2. **Deploy to the backend host:** Read `ops/AGENTS.local.md` (gitignored) for the host-specific deploy script and flags (`--sync-deps` when `pyproject.toml`/`uv.lock` changes, `--no-restart` for HTML/JS/docs-only edits). The deploy script `rsync`s code (excluding `.venv`, `data`, `ops`, `exports`, `.pytest_cache`), runs `pytest` on the backend host, restarts `hh-web` and OpenClaw gateway, and checks `/api/health`.

## 5. Managing OpenClaw for Household
- **API key & billing:** OpenClaw reads `GEMINI_API_KEY` from `~/.openclaw/.env` (`0600`). Use a **Tier 1 paid** Google AI Studio API key with a monthly spend cap at `https://ai.studio/spend`. After rotating the key in `~/.openclaw/.env`, run `openclaw gateway restart`.
- **Sessions & token hygiene:**
  - The PWA maintains separate sessions per member: `agent:main:web-<member>`.
  - Tapping **Clear** in the PWA Agent sheet calls `POST /api/agent/reset` (`openclaw sessions delete agent:main:web-<sender> --yes`).
- **Cron jobs & cost guardrails:** Keep OpenClaw's built-in `Proactive check (main)` cron **disabled** (`openclaw cron list --all` / `openclaw cron disable <id>`). The Household cron jobs listed in `hh skill` are zero-LLM command jobs.
- **Tool profile & cost/security hygiene:** Keep OpenClaw on `tools.profile = "minimal"` with `tools.alsoAllow = ["household__*", "web_search"]` (cuts per-call input tokens by ~70% and removes shell/filesystem access from the Household agent).
- **MCP updates:** After changing tool signatures or adding tools in `src/household/mcp_server.py`, run `openclaw gateway restart`.

# AGENTS.md — Coding Agent Guide for `Household`

> **Local ops:** If `ops/AGENTS.local.md` exists, read it before finishing any code or UI change (local VCS & deploy workflow).
> **CLI & ops reference:** Run `.venv/bin/hh skill` (or `--json`) for CLI commands, scopes, sender attribution, privacy/Tailscale/VAPID guardrails, `hh web`, and cron jobs. Do not duplicate that here.

## 1. Search & Context Hygiene (Do This First)
- **Never read, glob, or grep:** `src/household/static/ui/dist/app.js` (~6,800-line compiled `esbuild` output — edit `ui/ts/*.ts` instead), `node_modules/`, `package-lock.json`, `uv.lock`, `data/`, or `exports/`. (`.rgignore` excludes these from `rg`.)
- **Hotspot files — use targeted `rg` + line ranges, never full-file reads:** `monitor.py` (1.4k), `cli.py` (1.3k), `actions.ts` (1.2k), `web.py` (1.1k), `detail-modal.ts` (1k), `detail-tabs.ts` (880), `render.ts` (850), `01-base.css` (820), `02-sheets.css` (920).

## 2. Docs Routing Table (Source of Truth)
Read only the single doc that matches the task:
- `docs/OVERVIEW.md` — philosophy, core features, intentional trade-offs.
- `docs/ARCHITECTURE.md` — system diagram, SQLite schema, security/privacy model, runtime services.
- `docs/INSTALL.md` — install hub (flowchart, Tailscale, Funnel + web auth, Phone PWA, read-only Gmail, gotchas).
- `docs/INSTALL-DOCKER.md` — Docker Quick Try & full Compose stack.
- `docs/INSTALL-NATIVE.md` — native Linux/macOS install (`uv`, `hh init`, systemd/LaunchAgent).
- `docs/ADMIN.md` — day-2 ops (backups, restores, upgrades, logs, credentials, migration).
- `docs/CLI.md` — `hh` CLI usage & Docker invocation.
- `docs/AGENT.md` — user-facing Agent guide (also served in-app at `/api/docs/agent`).
- `docs/AGENT_INSTALL.md` — admin Agent setup (existing OpenClaw, non-Gemini models, direct MCP).
- `docs/EXTERNAL_AGENTS.md` — connecting external AI agents via Bearer API tokens, `/api/skill`, `/llms.txt`, and `/openapi.json`.
- `docs/HOSTING_HOUSEHOLDS.md` — hosting isolated per-household instances for friends & family (subdomains, auth, feature flags).
- `docs/USER_GUIDE.md` — complete UI reference (also served in-app at `/api/docs/user-guide`).
- `docs/WALKTHROUGHS.md` — hands-on guides (also served in-app at `/api/docs/walkthroughs`).
- `docs/POWER_USER.md` — practical power-user workflows, shortcuts, and CLI/automation tips (also served in-app at `/api/docs/power-user`).
- `docs/PHONE_SETUP.md` — 2-minute iOS/Android Home Screen setup.

## 3. Hard Conventions & Invariants
- **VCS:** Never commit `data/`, `ops/`, or `exports/`.
- **No hardcoded members:** Read members via `household.config` (`data/household_config.json`; built-in `SHARED_SCOPE = "Shared"`).
- **Gmail read-only guardrail:** Never add send/delete/trash/label-modifying methods to `gmail_client.py` or `mcp_server.py` (`READONLY_SCOPES = ["https://www.googleapis.com/auth/gmail.readonly"]`).
- **Schema extensibility:** Keep `scope`, `status`, and `dep_type` as unconstrained `TEXT`; put experimental fields in JSON `metadata` before promoting via `schema_migrations`.
- **No internal IDs in user-visible text:** Never reference tasks, projects, or dependencies by internal ID (e.g., `p-17`, `t-329`) in visible user text — titles, descriptions, notes, checklists, or UI copy. Always refer to them by human-readable title.
- **Verify writes from returned payloads:** After creating or updating tasks/projects via REST API, CLI, or MCP (especially checklists, tags, dates, places, and blockers), verify the returned fields and counts actually persisted before reporting success.
- **Keep `hh skill` in sync:** Update `src/household/skill.py` whenever changing `hh` CLI commands or operational rules.
- **Docs perspective:** Write user-facing docs (`README.md`, `docs/*.md`) for first-time readers with weight proportional to importance (never overemphasize recent changes).

## 4. Codebase Layout
- `src/household/config.py` — paths (`HOUSEHOLD_HOME`, `HOUSEHOLD_DB_PATH`, `HOUSEHOLD_AUTH_PATH`, `HOUSEHOLD_EXPORT_DIR`) and member/admin config.
- `src/household/auth.py` — optional lightweight web auth (`data/web_auth.json`, `scrypt` + HMAC cookie, rate limiter, `--trust-tailnet`).
- `src/household/db.py` — SQLite WAL connection, schema, `schema_migrations` (currently **v10**).
- `src/household/engine/` — `HouseholdEngine` package (`base.py`, `settings.py`, `enrichment.py`, `projects.py`, `tasks.py`, `dependencies.py`, `checklists.py`, `lifecycle.py`, `tags_trash.py`, `__init__.py`): CRUD, `#tags`, checklists, Trash, stale-edit conflict checks, timezones, cycle detection, `next_actions()`, `complete_task()`, `move_project_scope()`.
- `src/household/types.py` — shared `TypedDict` models.
- `src/household/exporter.py` — Markdown exporter (`exports/`).
- `src/household/backup.py` — SQLite hot backups, `PRAGMA integrity_check`, rotation, restore.
- `src/household/init_wizard.py` — `hh init` wizard + LaunchAgent/systemd renderers.
- `src/household/cli.py` — `hh` CLI entrypoint.
- `src/household/skill.py` — agent skill generator (`hh skill`).
- `src/household/mcp_server.py` — `hh-mcp` stdio MCP server (`household` in OpenClaw).
- `src/household/notifications.py` — VAPID keys, cross-user push, Web Push delivery.
- `src/household/gmail_client.py` — read-only Gmail client + policy + prompt-injection framing.
- `src/household/monitor.py` — email blocker checker, reminders, Morning Briefing, scheduler loop.
- `src/household/ui.py` — PWA HTML assembler (mtime-cached + `ETag`; `python -m household.ui --check`).
- `src/household/web.py` + `src/household/static/` — FastAPI server & zero-CDN PWA (`ui/ts/*.ts` -> `ui/dist/app.js`, `ui/styles/00-themes.css`, `01-base.css`, `02-sheets.css`, `ui/body.html`, `sw.js`, `manifest.webmanifest`).
- `deploy/` — systemd/LaunchAgent templates, Compose & Tailscale Serve/Funnel configs, example configs.
- `tests/` — `conftest.py`, `test_engine.py`, `test_web.py`, `test_monitor.py`, `test_cli.py`, `test_mcp.py`.

## 5. Verification Commands (Prefer Scoped Checks While Iterating)
```zsh
# During iteration — targeted & quiet to minimize log output:
.venv/bin/pytest -q tests/test_web.py -k auth
.venv/bin/mypy src/household/web.py

# Before finishing / shipping:
.venv/bin/pytest -q
.venv/bin/mypy src tests
npm run check          # only if src/household/static/ui/ts/*.ts changed (tsc + esbuild -> ui/dist/app.js)
.venv/bin/python -m household.ui --check
```
*(CSS/HTML edits and rebuilt `dist/app.js` reload without restarting `hh-web`. Restart OpenClaw after editing `mcp_server.py`.)*

## 6. OpenClaw Guardrails
- `GEMINI_API_KEY` in `~/.openclaw/.env` (`0600`); Tier 1 paid key + cap at `https://ai.studio/spend`. Restart after rotating: `openclaw gateway restart`.
- Per-member sessions: `agent:main:web-<member>`; PWA **Clear** calls `POST /api/agent/reset`.
- Keep built-in `Proactive check (main)` cron **disabled** (`openclaw cron list --all`). Household crons are zero-LLM command jobs.
- Keep `tools.profile = "minimal"` and `tools.alsoAllow = ["household__*", "web_search"]`.
- After editing `src/household/mcp_server.py`, run `openclaw gateway restart`.

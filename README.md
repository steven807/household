# Household

[![CI](https://github.com/steven807/household/actions/workflows/ci.yml/badge.svg)](https://github.com/steven807/household/actions/workflows/ci.yml)

> **Note:** This entire application — code, tests, UI, and documentation — was written by AI (specifically **Gemini 4 Neon**) under human direction.

A self-hosted, local-first task manager and dependency engine for a 1..N-member household—with an optional [OpenClaw](https://github.com/openclaw/openclaw) AI agent and strictly read-only Gmail blocker monitoring. Your data stays in a single local SQLite database on your own Linux, macOS, or Docker/NAS host, exposed over your private [Tailscale](https://tailscale.com/) network to a zero-CDN Progressive Web App (PWA).

## Highlights

- **Real Dependency Graphs & Automatic Unblocking:** Tasks can wait on other tasks (with cycle protection and transitive due-date/priority soft warnings), future dates, or incoming emails. The **Next** view shows only what you can act on right now; **Blocked** shows what's waiting (including `project on hold` / `cancelled` / `deleted` indicators).
- **Email-as-a-Blocker (Strictly Read-Only, Zero-LLM):** Hardcoded to the `gmail.readonly` OAuth scope with untrusted-content prompt-injection framing and proactive OAuth health alerts. A deterministic 15-minute monitor checks pending email blockers with zero LLM tokens and alerts the right phone when an expected reply arrives.
- **Local-First Data with Optional AI Agent:** Tasks, notes, and history stay in local SQLite. The optional OpenClaw MCP agent knows who is speaking and updates every device live *(default Gemini inference runs in Google's cloud under paid Tier 1 privacy terms; local Ollama and other providers are supported)*.
- **Tuned for a Household (`1..N` + `Shared`):** Independent project-vs-task **Who** assignment (no workspaces or enterprise ceremony), per-member IANA timezones, cross-user push alerts (assignments & unblocks), and configurable **Morning Briefings**.
- **Ordered & Unordered Shared Checklists:** Switch any task checklist between unordered mode (groceries: checked items sink to the bottom, 1-tap *Clear checked*) and ordered steps (`1., 2., 3.` procedures: items stay in order when checked, with `↑`/`↓` reorder controls). Atomic per-item operations merge concurrent offline/online edits cleanly, and any checklist can be promoted to its own project.
- **Unified Find, Views & `#tags`:** Combine Project chips, `#tag` chips, full-text search, and **Upcoming / Blocked / Done** views in one **Find** bar—plus dedicated **Lists** for non-todo collections (movies, books, restaurants) that stay out of **Next**.
- **Place-Based Presence Filtering (Optional):** Mark projects or tasks for specific places (like `Home`) and optionally connect Geofency webhooks (GPS coordinates are discarded immediately) so **Next** reflects what's actionable where you are.
- **Native Web Push, Themes & Offline-First PWA:** Zero external CDNs, Light/Dark modes and 4 themes, optional lightweight web auth (`--trust-tailnet`), instant launch from local cache, offline action queueing, soft-delete Trash, stale-edit conflict protection, and encrypted Web Push alerts (iOS & Android Home Screen PWAs + desktop browsers).
- **Automated Hot SQLite Backups & Built-In Scheduler:** Online `hh backup run` with `PRAGMA integrity_check`, 14-day rotation (`data/backups/`), safe `hh backup restore`, and an optional built-in `hh monitor loop` scheduler for Docker/non-OpenClaw deployments.

## Quick Start

**With Docker (fastest way to try):**
```sh
git clone https://github.com/steven807/household.git
cd household
HOUSEHOLD_MEMBERS="Alice,Bob" docker compose up --build
# Open http://localhost:8787
```

**Native Linux or macOS host:**
```sh
git clone https://github.com/steven807/household.git
cd household
uv sync --extra dev
.venv/bin/pytest -v

# Interactive onboarding wizard (creates data/household_config.json, SQLite DB, VAPID keys)
.venv/bin/hh init

# Start background web service (Linux systemd user service or macOS LaunchAgent)
.venv/bin/hh web start

# Expose privately over Tailscale HTTPS
tailscale serve --bg 8787
```

## Documentation

- **[Overview](docs/OVERVIEW.md)** — design philosophy, core capabilities, and intentional trade-offs.
- **[Architecture](docs/ARCHITECTURE.md)** — system diagram, SQLite schema, security/privacy model, and background monitors.
- **[Installation Hub & Gotchas](docs/INSTALL.md)** — choose between **[Docker / NAS](docs/INSTALL-DOCKER.md)** and **[Native Linux / macOS](docs/INSTALL-NATIVE.md)**, plus shared phone PWA, read-only Gmail, and production guardrails.
- **[Phone Setup Guide (iOS & Android)](docs/PHONE_SETUP.md)** — 2-minute Home Screen PWA + Tailscale + push notification guide for household members.
- **[Walkthroughs](docs/WALKTHROUGHS.md)** — hands-on guides (*Your First 5 Minutes*, *Working Together as a Household*, *Dependencies & Blockers*, *Shared Checklists*, *Projects & Shared Lists*, *Search, Filters & Views*, *Dates, Schedules & Repeating Tasks*, and *Using the AI Agent*).
- **[User Guide](docs/USER_GUIDE.md)** — full reference to the web and mobile app (Next/Projects/Lists, Filters, Notes, Checklists, Blockers, Schedules, Compact density, Past Alerts, Trash, and offline sync).
- **[CLI Guide (`hh`)](docs/CLI.md)** — everyday task/project/dependency commands, Docker/Synology invocation, backups, and monitors.
- **[Administration & Ops Guide](docs/ADMIN.md)** — backups & safe restore, upgrades, managing members/timezones, logs, key rotation, and host migration.
- **[AI Agent Guide](docs/AGENT.md)** — everyday uses, zero-LLM vs. AI automation, and privacy/safety tips (also browsable in-app).
- **[AI Agent Installation & Configuration](docs/AGENT_INSTALL.md)** — connecting an existing OpenClaw install, using non-Gemini models (Claude, OpenAI, Ollama, or direct MCP), and customizing tool profiles.
- **[Privacy Policy](PRIVACY.md)** — local-first, read-only Gmail data handling policy.
- **[Contributing](CONTRIBUTING.md)** — local dev setup, tests, and pull request guidelines.

## Contributing

Pull requests, bug reports, and suggestions are welcome! See **[Contributing](CONTRIBUTING.md)** for local dev setup, test commands, and guidelines.

## License

[BSD 3-Clause License](LICENSE).

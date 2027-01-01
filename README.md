# Household

[![CI](https://github.com/steven807/household/actions/workflows/ci.yml/badge.svg)](https://github.com/steven807/household/actions/workflows/ci.yml)

> **Note:** This entire application — code, tests, UI, and documentation — was written by AI (specifically **Gemini 4 Helium/Neon**) under human direction.

A self-hosted, local-first task manager and dependency engine for a 1..N-member household—with optional AI agent support ([OpenClaw](https://github.com/openclaw/openclaw) MCP or external agents via REST API) and strictly read-only Gmail blocker monitoring. Your data stays in a single local SQLite database on your own Linux, macOS, or Docker/NAS host, exposed over your private [Tailscale](https://tailscale.com/) network to a zero-CDN Progressive Web App (PWA).

## Highlights

- **Real Dependency Graphs & Automatic Unblocking:** Tasks and projects can wait on other tasks or projects (with cycle protection and transitive due-date/priority soft warnings), future dates, incoming emails, or external events. **Next** shows only what you can act on right now; **Browse → Blocked** shows what's waiting and why.
- **Email-as-a-Blocker (Strictly Read-Only, Zero-LLM):** Hardcoded to the `gmail.readonly` OAuth scope with untrusted-content prompt-injection framing. A deterministic 15-minute monitor checks pending email blockers with zero LLM tokens and alerts the right phone when an expected reply arrives.
- **In-Place Repeating Tasks & Projects:** Completing a recurring task or project rolls it forward in place (with checklist reset and optional lead-time deferrals) instead of spawning duplicate completed items, and open tasks automatically escalate to **High** within 24 hours of their due date.
- **Dual-Mode Shared Checklists & Project Promotion:** Switch any task checklist between unordered mode (groceries) and ordered steps (`1., 2., 3.` procedures), or promote any checklist into its own project—preserving ordered steps as task dependencies.
- **Tuned for a Household (`1..N` + `Shared`):** Independent project-vs-task **Who** assignment (no workspaces or enterprise ceremony), per-member timezones, cross-user push alerts (assignments & unblocks), configurable **Morning Briefings**, and dedicated non-todo **Lists** that stay out of **Next**, **Blocked**, and briefings.
- **Local-First Data with Optional AI Agents:** Tasks, notes, and history stay in local SQLite. Connect the optional OpenClaw MCP agent *(default Gemini inference runs in Google's cloud under paid Tier 1 privacy terms; local Ollama and other providers are supported)* or any external agent via revocable Bearer API tokens, `/api/skill`, `/llms.txt`, and `/openapi.json`.
- **Zero-CDN, Offline-First PWA with Native Web Push:** Instant launch from local cache, offline action queueing, optional lightweight web auth (`--trust-tailnet`), and encrypted iOS/Android Home Screen Web Push alerts with no App Store or developer account.
- **Place-Based Presence Filtering (Optional):** Mark projects or tasks for specific places (like `Home`) and optionally connect Geofency webhooks (GPS coordinates are discarded immediately) so **Next** reflects what's actionable where you are.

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
- **[Walkthroughs](docs/WALKTHROUGHS.md)** — step-by-step hands-on guides from first launch through dependencies, checklists, lists, scheduling, and the AI agent.
- **[User Guide](docs/USER_GUIDE.md)** — complete reference to the web and mobile app.
- **[Power User Guide](docs/POWER_USER.md)** — practical shortcuts, workflows, and CLI/automation tips.
- **[CLI Guide (`hh`)](docs/CLI.md)** — everyday task/project/dependency commands, Docker/Synology invocation, backups, and monitors.
- **[Administration & Ops Guide](docs/ADMIN.md)** — backups & safe restore, upgrades, managing members/timezones, logs, key rotation, and host migration.
- **[AI Agent Guide](docs/AGENT.md)** — everyday uses, zero-LLM vs. AI automation, and privacy/safety tips (also browsable in-app).
- **[AI Agent Installation & Configuration](docs/AGENT_INSTALL.md)** — connecting an existing OpenClaw install, using non-Gemini models (Claude, OpenAI, Ollama, or direct MCP), and customizing tool profiles.
- **[Connecting External AI Agents](docs/EXTERNAL_AGENTS.md)** — driving Household's REST API from ChatGPT Custom GPT Actions, Antigravity, Claude, or custom scripts using revocable Bearer API tokens, `/api/skill`, `/llms.txt`, and `/openapi.json`.
- **[Hosting Household for Friends & Family](docs/HOSTING_HOUSEHOLDS.md)** — running isolated per-household instances with HTTPS subdomains, required auth, optional feature flags, and backups.
- **[Privacy Policy](PRIVACY.md)** — local-first, read-only Gmail data handling policy.
- **[Contributing](CONTRIBUTING.md)** — local dev setup, tests, and pull request guidelines.

## Contributing

Pull requests, bug reports, and suggestions are welcome! See **[Contributing](CONTRIBUTING.md)** for local dev setup, test commands, and guidelines.

## License

[BSD 3-Clause License](LICENSE).

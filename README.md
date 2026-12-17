# Household

A private, local-first task manager, dependency engine, and personal AI assistant built for 1..N household members. Runs on your own macOS or Linux host, connects securely to your phones and computers over a private [Tailscale](https://tailscale.com/) network, and combines a zero-CDN Progressive Web App (PWA) with an optional [OpenClaw](https://github.com/openclaw/openclaw) MCP agent and strictly read-only Gmail blocker monitoring.

## Highlights

- **Real Dependency Graphs & Automatic Unblocking:** Tasks can wait on other tasks (with cycle protection and transitive due-date/priority warnings), future dates, or incoming emails. The **Next** view shows only what you can act on right now; **Blocked** shows what's waiting (including `project on hold` / `cancelled` / `deleted` indicators).
- **Multi-Member Scopes (`1..N` + `Shared`):** Configure household members in `data/household_config.json`. Projects and tasks have independent scopes, with per-member IANA timezones, cross-user push alerts (assignments & unblocks), and configurable per-member **Morning Briefings**.
- **Ordered & Unordered Shared Checklists:** Switch any task checklist between unordered mode (groceries: checked items sink to the bottom, 1-tap *Clear checked*) and ordered steps (`1., 2., 3.` procedures: items stay in order when checked, with `↑`/`↓` reorder controls). Atomic per-item operations merge concurrent offline/online edits cleanly.
- **Unified Filter, Views & `#tags`:** Combine Project chips, `#tag` chips, full-text search, and **Upcoming / Blocked / Done** views in one filter bar—plus dedicated **Lists** for non-todo collections (movies, books, restaurants) that stay out of **Next**.
- **Native Web Push & Offline-First PWA:** Zero external CDNs, instant launch from local cache, offline action queueing, soft-delete Trash, stale-edit conflict protection, and encrypted Web Push alerts (iOS & Android Home Screen PWAs + desktop browsers).
- **Strictly Read-Only Gmail Integration (Optional):** Hardcoded to `gmail.readonly` OAuth scope with untrusted-content prompt-injection framing and proactive OAuth health alerts.
- **Automated Hot SQLite Backups:** Online `hh backup run` with `PRAGMA integrity_check`, 14-day rotation (`data/backups/`), and safe `hh backup restore`.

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
- **[Docker Installation](docs/INSTALL-DOCKER.md)** — 1-command Core container trial and full self-hosted Docker Compose stack (Synology NAS / Linux server with Tailscale sidecar, scheduler, and minimal OpenClaw Agent).
- **[Native Installation & Gotchas](docs/INSTALL.md)** — native Linux/macOS setup, OpenClaw MCP + zero-LLM cron configuration, Gmail read-only setup, and production lessons learned.
- **[iPhone Setup Guide](docs/IPHONE_SETUP.md)** — 2-minute Home Screen PWA + Tailscale + push notification guide for household members.
- **[Privacy Policy](PRIVACY.md)** — local-first, read-only Gmail data handling policy.

## License

[BSD 3-Clause License](LICENSE).

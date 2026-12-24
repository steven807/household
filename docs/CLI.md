# Household CLI (`hh`) Guide

Every action available in the web app and AI Agent can also be run from the command line using `hh` — with optional `--json` output for scripts and automation.

---

## How to Invoke `hh`

### Native Linux / macOS install
Run directly from the repository virtual environment (or add `<repo>/.venv/bin` to your `PATH`):
```sh
.venv/bin/hh next
```

### Docker Compose — Quick Try (`docker-compose.yml`)
```sh
docker compose exec household hh next
```

### Docker Compose — Full Stack (`deploy/docker-compose.nas.yml`)
```sh
docker compose --env-file .env -f deploy/docker-compose.nas.yml exec household hh next
```
- **Synology DSM:** `/var/run/docker.sock` is owned by `root`, so prefix with `sudo /usr/local/bin/docker`:
  ```sh
  sudo /usr/local/bin/docker compose --env-file .env -f deploy/docker-compose.nas.yml exec household hh next
  ```
- **Handy shell alias** (add to `~/.bashrc`, `~/.zshrc`, or `~/.profile`):
  ```sh
  # Linux / macOS Docker:
  alias hh='docker compose --env-file ~/household/.env -f ~/household/deploy/docker-compose.nas.yml exec household hh'

  # Synology DSM (replace <container> with the household container name from `sudo /usr/local/bin/docker ps`):
  alias hh='sudo /usr/local/bin/docker exec -i <container> hh'
  ```

*(Inside Docker, `HOUSEHOLD_HOME=/data` is already configured, so `hh` automatically uses the live database at `/data/data/household.db` without needing `--db`.)*

---

## Global Flags

Place global flags **before** the subcommand:

- `--actor <name>` — attribute changes in `activity_log` and set the default scope (defaults to `Shared`)
- `--json` — emit machine-readable JSON output
- `--db <path>` — override the SQLite database path

```sh
hh --actor Alice --json next
```

---

## Everyday Commands

### Next Actions & Tasks
```sh
hh next                                                   # Unblocked actionable tasks
hh next --scope Alice --include-shared                    # Alice + Shared next actions
hh next --tag errands                                     # Filter by #tag

hh task add "Call dentist" --due 2026-12-20 --priority high
hh task add "Buy groceries" --item "Milk" --item "Eggs" --tag errands
hh task list --blocked                                    # Tasks waiting on blockers
hh task show t-42                                         # Full details, notes, checklist, blockers
hh task update t-42 --due 2026-12-22 --notes "Ask about X-rays"
hh task done t-42                                         # Complete (rolls repeats, unblocks dependents)
hh task reopen t-42                                       # Undo completion / reopen
hh task delete t-42                                       # Soft-delete to Trash (--permanent to purge)
```

### Projects & Lists
```sh
hh project add "Home Maintenance" --scope Shared --priority medium
hh project add "Movies to Watch" --status list --scope Shared   # Stays out of Next Actions
hh project list
hh project show p-3
hh project move p-3 Shared --cascade matching
```

### Checklists & Dependencies (Blockers)
```sh
hh checklist add t-42 "Bread" "Apples"
hh checklist check t-42 "Bread"
hh checklist clear-checked t-42
hh checklist mode t-42 ordered                            # Numbered 1, 2, 3 steps

hh dep add t-43 --type task --on-task t-42                # Blocked until t-42 is done
hh dep add t-44 --type date --until 2027-01-15            # Deferred until date
hh dep add t-45 --type email --description "Waiting on invoice" --query "from:billing@example.com"
hh dep pending
hh dep resolve d-7 --status satisfied
```

### Trash, Activity Log, Timezones, & Export
```sh
hh trash list
hh trash restore t-42
hh trash empty

hh activity --limit 25                                    # Recent audit & automation log
hh activity --automations                                 # Filter to monitors & push notifications

hh tz show
hh tz set America/New_York --scope Alice                  # Per-member travel timezone

hh export                                                 # Write Markdown snapshots to exports/
```

---

## Operations & Maintenance Commands

```sh
# Read-only Gmail helpers (gmail.readonly only)
hh gmail status
hh gmail auth --member Alice
hh gmail search "from:school@example.com" --member Alice

# Zero-LLM monitors & built-in scheduler loop
hh monitor run [--dry-run]                                # Check pending email blockers
hh monitor reminders [--dry-run]                          # Check due reminders & 24h alerts
hh monitor digest [--dry-run] [--force]                   # Check Morning Briefings
hh monitor digest-config --scope Alice --enable --time 08:00
hh monitor inbox --member Alice --dry-run                 # Preview daily inbox scan
hh monitor loop [--once] [--dry-run] [--no-notify]       # Continuous background scheduler

# Hot SQLite backups (with PRAGMA integrity_check & rotation)
hh backup run --keep 14 [--dir <path>]
hh backup list [--dir <path>]
hh backup restore data/backups/household-2026-12-16-000000.db [--no-safety-backup]

# Place-based presence & Geofency webhooks
hh presence status [--member <name>] [--place <slug>]
hh presence log [-n <N>]
hh presence token set <member> [--token <tok>]
hh presence token revoke <member> | status
hh presence forward add <member> <url> [--name <label>] [--method POST|GET]
hh presence forward remove <member> [--name <label>] | list [--member <name>]

# Native background web server (Linux systemd / macOS launchd)
hh web status | start | stop | restart | logs

# Optional lightweight web authentication (for Tailscale Funnel / non-VPN phones)
hh web auth status
hh web auth enable [--passphrase PASS] [--trust-tailnet]
hh web auth rotate [--passphrase PASS] [--trust-tailnet|--no-trust-tailnet]
hh web auth disable

# Complete, always-current command & Python API reference
hh skill
hh skill --api
```

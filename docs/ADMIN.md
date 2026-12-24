# Household Administration & Operations Guide

Day-2 maintenance for whoever runs the Household server — covering backups and restores, upgrades, member management, logs, credential rotation, and migrating to a new host.

> **CLI reference:** For everyday task/project commands and Docker/Synology `hh` invocation tips (including shell aliases), see [CLI.md](CLI.md).

---

## 1. Backups & Safe Restore

Household uses SQLite's online hot-backup API (`hh backup run --keep 14`), which safely copies `household.db` while the server is live, verifies every backup with `PRAGMA integrity_check`, and rotates old snapshots automatically.

- **Where backups live:**
  - **Native:** `data/backups/`
  - **Docker (full stack):** `nas-data/data/backups/` (mounted as `/data/data/backups/` inside the containers)
- **Automatic schedule:**
  - **Docker (`scheduler` container):** Runs automatically every 24 hours (`HOUSEHOLD_BACKUP_INTERVAL_SEC=86400`, `HOUSEHOLD_BACKUP_KEEP=14`).
  - **Native:** Runs via the daily OpenClaw cron job or `hh monitor loop`.

### Listing & Taking Manual Backups
```sh
# Native
.venv/bin/hh backup list
.venv/bin/hh backup run --keep 14

# Docker (full stack — prefix with `sudo /usr/local/bin/docker` on Synology DSM)
docker compose --env-file .env -f deploy/docker-compose.nas.yml exec household hh backup list
docker compose --env-file .env -f deploy/docker-compose.nas.yml exec household hh backup run --keep 14
```

### Restoring a Backup Safely
Always stop the web server and scheduler before restoring so nothing writes to `household.db` mid-restore:

```sh
# Native
.venv/bin/hh web stop
.venv/bin/hh backup restore data/backups/household-YYYY-MM-DD-HHMMSS.db
.venv/bin/hh web start

# Docker (full stack)
docker compose --env-file .env -f deploy/docker-compose.nas.yml stop household scheduler
docker compose --env-file .env -f deploy/docker-compose.nas.yml run --rm --entrypoint "" household \
  hh backup restore /data/data/backups/household-YYYY-MM-DD-HHMMSS.db
docker compose --env-file .env -f deploy/docker-compose.nas.yml start household scheduler
```

> **Off-box backups:** For extra peace of mind, replicate `data/backups/` (or `nas-data/data/backups/`) to an encrypted cloud backup or external drive. Avoid backing up `gmail_*.json` or `vapid_keys.json` to unencrypted locations.

---

## 2. Upgrading & Restarting

### Docker / Synology NAS
```sh
git pull
docker compose --env-file .env -f deploy/docker-compose.nas.yml up -d --build
```
- Because [Dockerfile](../Dockerfile) caches Python and Node/OpenClaw base layers before `COPY src/`, code upgrades only rebuild the thin top layer.
- In [deploy/docker-compose.nas.yml](../deploy/docker-compose.nas.yml), `src/household/static/` is bind-mounted read-only into `household`, so pure UI updates (`body.html`, CSS, rebuilt `dist/app.js`) take effect immediately after `git pull` with zero container rebuild or restart.

### Native Linux / macOS
```sh
git pull
uv sync --extra dev
.venv/bin/hh web restart

# If MCP tools in src/household/mcp_server.py changed and you use OpenClaw:
openclaw gateway restart
```

---

## 3. Managing Household Members & Timezones

### Adding or Removing Members
1. Edit `data/household_config.json` (or `nas-data/data/household_config.json` in Docker) and update `"members"` and `"admin"` (`"Shared"` is always built-in).
2. In the [Tailscale Admin Console → Users](https://login.tailscale.com/admin/users), invite new household members (or revoke removed users).
3. New members open the app on their phone ([PHONE_SETUP.md](PHONE_SETUP.md)), pick their name under **⚙ Preferences**, and tap **Enable Alerts**.

### Per-Member Timezones
Each member has their own timezone (standard IANA name, used for `defer_until` dates, reminders, and Morning Briefings):
```sh
hh tz set America/New_York --scope Alice
hh tz set America/Los_Angeles --scope Bob
```

---

## 4. Health Checks, Logs & Troubleshooting

### Quick Health Check
```sh
curl -s https://<your-host>.<your-tailnet>.ts.net/api/health
# -> {"status":"ok"}
```

### Viewing Logs
```sh
# Docker / NAS
docker logs --tail 40 deploy-household-1
docker logs --tail 40 deploy-scheduler-1
docker logs --tail 40 deploy-tailscale-1

# Native Linux (systemd)
.venv/bin/hh web status
journalctl --user -u household-web -n 40 --no-pager

# Native macOS (LaunchAgent)
.venv/bin/hh web status
tail -n 40 ~/Library/Logs/household-web.log

# OpenClaw Agent logs (native)
openclaw logs --limit 40
```

### Testing Background Monitors Manually
You can run any monitor on demand (add `--dry-run` to preview without modifying tasks or sending push alerts):
```sh
hh monitor run --dry-run                    # Email blocker checks + Gmail OAuth health check
hh monitor reminders --dry-run              # Task reminders & 24h due-soon alerts
hh monitor digest --dry-run                 # Morning Briefing preview
hh monitor inbox --member Alice --dry-run   # Daily pre-filtered Gmail inbox scan
```

---

## 5. Rotating Credentials & Re-Authorizing Gmail

### Rotating Optional Web Auth Passphrase & Toggling Funnel
If you enabled [lightweight web auth](INSTALL.md#optional-reaching-household-without-a-vpn-tailscale-funnel--lightweight-auth) (for example, to access Household over Tailscale Funnel from a phone without a VPN) and ever lose a phone or want to revoke all sessions:
```sh
hh web auth rotate --passphrase "new-memorable-passphrase" --trust-tailnet
hh web auth status                              # Inspect enabled / trust_tailnet state
```
This stores a new salted `scrypt` hash and signing secret in `data/web_auth.json` (`0600`, written atomically) and immediately invalidates all existing session cookies. *(Omit `--passphrase` to auto-generate a random high-entropy token instead.)* If an existing `data/web_auth.json` is unreadable or corrupted, `hh-web` fails closed with HTTP `503` instead of silently disabling auth.

To check or turn off Funnel:
- **Check status:** `tailscale funnel status` (on Docker/NAS: `docker exec deploy-tailscale-1 tailscale funnel status`).
- **Return to private Tailscale Serve:** run `tailscale funnel off` on native (or remove `TS_SERVE_CONFIG_FILE` from `.env` and recreate `tailscale` on Docker/NAS), then optionally run `hh web auth disable`.

### Rotating Your LLM API Key
- **Docker:** Update `GEMINI_API_KEY` (or your chosen provider key — see [AGENT_INSTALL.md](AGENT_INSTALL.md#using-a-non-gemini-model-claude-openai-ollama-or-direct-mcp)) in `.env` (`chmod 600 .env`) and restart `household`:
  ```sh
  docker compose --env-file .env -f deploy/docker-compose.nas.yml up -d --force-recreate household
  ```
- **Native:** Update `~/.openclaw/.env` (`chmod 600`) and run `openclaw gateway restart`. *(Remember: if `GEMINI_API_KEY` is also exported in your interactive shell profile, remove it so CLI checks match the background service.)*

### Re-Authorizing Read-Only Gmail
Every 15-minute `hh monitor run` proactively checks Gmail OAuth health and pushes a **"Gmail Re-Auth Needed"** alert if a token expires or is revoked.
1. On a machine with a browser, re-run:
   ```sh
   .venv/bin/hh gmail auth --member Alice
   ```
2. **If running on Docker / NAS:** Copy the updated `data/gmail_token_alice.json` into `nas-data/data/` and make sure container UID `1000` owns or can write it (on Linux: `sudo chown 1000:1000 nas-data/data/gmail_token_alice.json`; on Synology DSM: `chmod 666 nas-data/data/gmail_token_alice.json` or recreate it inside `deploy-household-1` with `0600`).
3. Verify with `hh monitor run` (or `hh gmail search "in:inbox" --member Alice --max 1`).
4. *Tip:* Keep your Google Cloud OAuth consent screen in **In production** publishing status so refresh tokens don't expire every 7 days.

---

## 6. Migrating to a New Host

1. Take a verified hot backup on the old host (`hh backup run`) and stop Household services (`hh web stop` or `docker compose stop household scheduler`) so no new writes arrive during the copy.
2. Copy these files from `data/` to the new host's `data/` (or `nas-data/data/`):
   - `household.db` (or the verified backup `.db` renamed to `household.db`)
   - `household_config.json`
   - Any `gmail_credentials.json`, `gmail_policy.json`, and `gmail_token_*.json`
3. **Skip `vapid_keys.json`:** Let the new host generate a fresh VAPID Web Push signing keypair matching its new Tailscale HTTPS origin. Each household member simply opens the new URL, adds it to their Home Screen, and taps **Enable Alerts** once.
4. **If moving to Docker / NAS:** Ensure container UID `1000` can read/write `household.db` and `gmail_*.json` (see [INSTALL-DOCKER.md](INSTALL-DOCKER.md#setup-steps)).
5. Start the new host, verify `/api/health`, and disable any old Household services/crons on the retired machine.

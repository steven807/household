# Installing & Configuring Household

This guide covers a clean installation of **Household** on macOS (Apple Silicon or Intel), along with real-world setup glitches and guardrails we discovered in production.

> Prefer an automated setup on a fresh host? Run `.venv/bin/hh init` (interactive wizard) and `.venv/bin/hh web start` after cloning the repo.

---

## Quick Try with Docker (Core Web & PWA)

To try Household's task, project, dependency, and PWA experience without installing Python, Node, or OpenClaw on your host:

```zsh
git clone <repo-url> household
cd household
HOUSEHOLD_MEMBERS="Alice,Bob" docker compose up --build
```

Then open **`http://localhost:8787`** in your browser. State is persisted in the `household-data` Docker volume (`/data`), and `HOUSEHOLD_MEMBERS` auto-creates `household_config.json` on first boot (it never overwrites an existing config). You can also run CLI commands inside the container:

```zsh
docker compose exec household hh next
```

### Accessing the container from your phone (why HTTPS / Tailscale matters)

- **Same computer (`http://localhost:8787`):** Works out of the box — browsers treat `localhost` as a secure context, so you can try the full web UI immediately.
- **Phone on home Wi-Fi (`http://<your-host-ip>:8787`):** The web UI will load in a regular browser tab while you are on your home network, **but** mobile browsers (iOS Safari and Android Chrome) require **HTTPS** for Service Workers, offline caching, Home Screen PWA installation, and Web Push notifications — and plain LAN IPs stop working once you leave home.
- **Phone anywhere with Tailscale (recommended):** Because `docker-compose.yml` publishes port `8787` on your host, if you already run Tailscale on that host (with MagicDNS and HTTPS Certificates enabled in the Tailscale admin console), a single host command gives the container a private, trusted HTTPS URL:
  ```zsh
  tailscale serve --bg 8787
  ```
  Open the resulting `https://<host>.<tailnet>.ts.net` URL on your phone (with Tailscale connected) to install Household to your Home Screen and enable Push Alerts — both at home and on cellular, with no public ports exposed. *(Tip: once Tailscale Serve is enabled, you can change the port mapping in `docker-compose.yml` to `127.0.0.1:8787:8787` so it isn't exposed on your local LAN. If you don't use Tailscale, any HTTPS reverse proxy such as Caddy or Nginx fronting port `8787` works the same way.)*

*(The base container runs Household Core without the optional OpenClaw AI Agent or Gmail monitor — follow the full container stack below or the native host installation if you want the conversational agent, Tailscale HTTPS sidecar, and automated monitors.)*

### Full Container Stack (Synology NAS / Self-Hosted Docker)

For an always-on NAS or Linux server (such as a Synology DS920+ with Container Manager), [deploy/docker-compose.nas.yml](../deploy/docker-compose.nas.yml) runs the complete stack in three memory-capped containers (~450–550 MB RAM total):

- **`tailscale`** — dedicated Tailscale HTTPS sidecar (`https://<TS_HOSTNAME>.<tailnet>.ts.net`) using [deploy/tailscale-serve.json](../deploy/tailscale-serve.json), no host Tailscale package required.
- **`household`** (`target: full`) — `hh-web` + minimal OpenClaw gateway (`tools.profile = "minimal"`, `hh-mcp` registered, inference offloaded to Gemini in the cloud).
- **`scheduler`** (`target: core`) — runs `hh monitor loop` for 5-minute reminders/Morning Briefing, 15-minute Gmail blocker checks (when Gmail tokens are present), optional daily inbox scan, and daily SQLite hot backups.

```zsh
cp deploy/env.nas.example .env
# Edit .env: set TS_AUTHKEY, TS_HOSTNAME, HOUSEHOLD_MEMBERS, and optional GEMINI_API_KEY
docker compose --env-file .env -f deploy/docker-compose.nas.yml up -d --build
```

*(On Synology DSM, you can either run this via Container Manager → Projects or `sudo /usr/local/bin/docker compose --env-file .env -f deploy/docker-compose.nas.yml up -d --build` over SSH. Keep `nas-data/` on a local NAS volume, never an NFS/SMB mount.)*

---

## 1. Prerequisites

- **macOS** (Apple Silicon or Intel, macOS 15 Sequoia or newer)
- **Homebrew** (`/opt/homebrew/bin` on Apple Silicon, `/usr/local/bin` on Intel)
- **Python 3.11+ & `uv`** (`brew install uv`)
- **Node.js v24 LTS+** (`brew install node`)
- **Jujutsu (`jj`)** (`brew install jj`) — optional, for version control
- **Tailscale** (`brew install --cask tailscale`) — signed into your private tailnet with **MagicDNS** and **HTTPS Certificates** enabled in the Tailscale admin console
- **OpenClaw** (`npm install -g openclaw`)
- **Google AI Studio API key** (Tier 1 paid billing recommended; see [Glitches & Gotchas](#6-known-glitches--gotchas) below)

---

## 2. Clone & Install Python Environment

```zsh
mkdir -p ~/src
# Clone the repository into any directory you prefer
git clone <repo-url> household
cd household
export REPO_DIR="$(pwd)"
uv sync --extra dev
.venv/bin/pytest -v

# Run the interactive onboarding wizard (creates data/household_config.json, SQLite DB, and VAPID keys)
.venv/bin/hh init
```

> **Note:** Never copy `.venv/` between Apple Silicon (`arm64`) and Intel (`x86_64`) Macs — always run `uv sync --extra dev` fresh on the target machine.
>
> **Household config:** `hh init` writes `data/household_config.json` (see `deploy/household_config.example.json`) with your configured `"members"` and `"admin"`. The `"Shared"` scope is always built-in.

---

## 3. Start `hh-web` as a Background Service + Tailscale HTTPS

1. Install and start `hh-web` (automatically installs a macOS **LaunchAgent** from `deploy/com.household.web.plist` on macOS, or a **systemd user service** from `deploy/household-web.service` on Linux):
   ```zsh
   .venv/bin/hh web start
   .venv/bin/hh web status
   curl -s http://127.0.0.1:8787/api/health
   # -> {"status":"ok"}
   ```
   *(On Linux, run `loginctl enable-linger "$USER"` once so the user service stays up after logout. On other OSes, run `.venv/bin/hh-web` directly.)*
2. Expose `127.0.0.1:8787` over HTTPS **only** to your private Tailscale tailnet:
   ```zsh
   tailscale serve --bg 8787
   tailscale serve status
   ```
3. On each iPhone (connected to Tailscale):
   - Open `https://<your-mac>.<your-tailnet>.ts.net` in Safari.
   - Tap **Share → Add to Home Screen**.
   - Open the installed PWA, tap **⚙ Preferences**, select your name, and tap **Enable Alerts**.
   - **Recommended iOS notification settings** (so alerts don't disappear before you see them): open iPhone **Settings → Notifications → Household**, enable **Lock Screen**, **Notification Center**, and **Sounds**, and change **Banner Style** from **Temporary** to **Persistent** so banners stay on screen until tapped or swiped away.

---

## 4. Configure OpenClaw (AI Agent + Zero-LLM Cron Monitors)

1. **Store your Gemini API key** in `~/.openclaw/.env` (`0600` permissions):
   ```bash
   mkdir -p ~/.openclaw/workspace
   read -rsp "Paste GEMINI_API_KEY: " NEW_KEY && echo ""
   printf 'GEMINI_API_KEY=%s\n' "$NEW_KEY" > ~/.openclaw/.env
   chmod 600 ~/.openclaw/.env
   unset NEW_KEY
   ```
2. **Set models and the lean tool profile** *(critical for cost & security — see gotchas below)*:
   ```zsh
   openclaw models set google/gemini-4-hydrogen
   openclaw models fallbacks add google/gemini-4-neon
   openclaw config set agents.defaults.modelPolicy.allow '["google/*"]' --strict-json
   openclaw config set tools.profile '"minimal"' --strict-json
   openclaw config set tools.alsoAllow '["household__*","web_search"]' --strict-json
   ```
3. **Register the `household` MCP server** and start the gateway:
   ```zsh
   openclaw mcp set household "{\"command\":\"$REPO_DIR/.venv/bin/hh-mcp\",\"cwd\":\"$REPO_DIR\",\"env\":{\"HOUSEHOLD_HOME\":\"$REPO_DIR\"}}"
   openclaw gateway start
   ```
4. **Disable OpenClaw's built-in `Proactive check (main)` cron** (if present) so it doesn't burn tokens every 30 minutes:
   ```zsh
   openclaw cron list --all
   # If "Proactive check (main)" is listed and enabled:
   openclaw cron disable <job-id>
   ```
5. **Register the four zero-LLM Household cron jobs:**
   ```zsh
   openclaw cron add "Email blocker monitor" \
     --every 15m \
     --command "$REPO_DIR/.venv/bin/hh monitor run" \
     --command-cwd "$REPO_DIR"

   openclaw cron add "Task reminders" \
     --every 5m \
     --command "$REPO_DIR/.venv/bin/hh monitor reminders" \
     --command-cwd "$REPO_DIR"

   openclaw cron add "Morning briefing" \
     --every 5m \
     --command "$REPO_DIR/.venv/bin/hh monitor digest" \
     --command-cwd "$REPO_DIR"

   openclaw cron add "Daily SQLite backup" \
     --every 24h \
     --command "$REPO_DIR/.venv/bin/hh backup run --keep 14" \
     --command-cwd "$REPO_DIR"
   ```

---

## 5. Strictly Read-Only Gmail Integration (Optional)

Only **one** Google Cloud project and OAuth client (`data/gmail_credentials.json`) is needed for the entire household. Each household member then authorizes their own Gmail account separately so personal emails stay private to that member.

1. In [Google Cloud Console](https://console.cloud.google.com/), create a single project, enable the **Gmail API**, and configure **Google Auth Platform → Audience** (OAuth consent screen).
2. **Set Publishing Status to `In production`** (you do *not* need to submit for Google App Verification for personal use — up to 100 personal users can authorize against your project, and this prevents 7-day refresh-token expiry).
   - *(If you leave Publishing Status in `Testing`, you must add each household member's Gmail address under **Test users**, and tokens will expire every 7 days.)*
3. Create an **OAuth Client ID** of type **Desktop app**, download the JSON, and save it to:
   ```zsh
   mkdir -p "$REPO_DIR/data" && chmod 700 "$REPO_DIR/data"
   mv ~/Downloads/client_secret_*.json "$REPO_DIR/data/gmail_credentials.json"
   chmod 600 "$REPO_DIR/data/gmail_credentials.json"
   ```
4. Authorize read-only access (`gmail.readonly` only) **once per household member** who wants Gmail integration:
   ```zsh
   cd "$REPO_DIR"
   .venv/bin/hh gmail auth --member Alice
   .venv/bin/hh gmail auth --member Bob
   ```
   - Each member signs into their own Google account in the browser window. *(On the unverified personal app warning screen, click **Advanced → Go to `<app>` (unsafe) → Continue**.)*
   - Tokens are saved separately as `data/gmail_token_<member>.json` with `0600` permissions.
   - If your host is headless (e.g., a Mac mini without a display), you can run `hh gmail auth --member <Name>` on a laptop with the same `data/gmail_credentials.json` and `scp` the resulting `data/gmail_token_<name>.json` (`chmod 600`) to `$REPO_DIR/data/` on the host.
5. Verify who is connected:
   ```zsh
   .venv/bin/hh gmail status
   ```
   - **Privacy & routing:** Agent searches (`gmail_search_readonly`), PWA query previews, and personal-scope email blockers only read that member's own mailbox. `Shared` email blockers check all connected mailboxes.

### Daily Inbox Scan (Optional)

Each connected member can optionally run a daily pre-filtered Gmail scan (`hh monitor inbox`) that surfaces new actionable tasks (not already in their personal or `Shared` tasks) tagged `#daily-update`:

1. **Preview with `--dry-run` first:**
   ```zsh
   .venv/bin/hh monitor inbox --member Alice --dry-run
   ```
   - Uses `in:inbox category:primary newer_than:2d` by default, strips HTML boilerplate and quoted reply threads, frames email text as `<untrusted_email_content>` (strictly additive task creation only), and records scanned `message_id`s in `household.db` (`processed_emails`) so already-scanned emails are skipped with **zero LLM calls** on quiet days.
2. **Customize noise filters (`data/gmail_policy.json`):**
   ```zsh
   cp deploy/gmail_policy.example.json data/gmail_policy.json
   chmod 600 data/gmail_policy.json
   ```
   Edit `exclude_queries`, `ignore_senders`, and `ignore_subjects` to filter out high-volume newsletters or automated notifications so they don't crowd out real personal mail.
3. **Schedule a daily OpenClaw cron (one per member who wants it):**
   ```zsh
   openclaw cron add "Daily inbox scan (Alice)" \
     --cron "30 7 * * *" \
     --tz "America/Los_Angeles" \
     --command "$REPO_DIR/.venv/bin/hh monitor inbox --member Alice" \
     --command-cwd "$REPO_DIR"
   ```
   - Pass `--tag <slug>` to customize the tag (default `daily-update`) or `--no-notify` to skip push alerts.

---

## 6. Known Glitches & Gotchas

Real issues we hit in production and how to avoid them:

### OpenClaw `tools.profile = "coding"` token bloat & MCP wildcard syntax
- **Symptom:** Every single LLM call sends ~38,000 input tokens even on a brand-new empty session (`effective session tool catalog contains 81 tools`), burning budget fast.
- **Cause:** OpenClaw defaults to `tools.profile = "coding"`, which loads ~60 unused shell/filesystem/git/browser tools on top of Household's ~22 MCP tools.
- **Fix:** Set `tools.profile` to `"minimal"` and `tools.alsoAllow` to `["household__*", "web_search"]`.
- **Gotcha:** Passing `"household"` in `tools.alsoAllow` does **not** expose the MCP server's tools (`mcp: 0 loaded`). You **must** use the double-underscore wildcard **`"household__*"`**. This cuts per-call input tokens by ~70% (~11k/call) and removes shell/filesystem access from the Household agent.

### OpenClaw `Proactive check (main)` cron silently burns millions of tokens
- **Symptom:** Millions of input tokens consumed overnight with no user chat activity.
- **Cause:** OpenClaw's built-in `Proactive check (main)` cron fires every 30 minutes against `agent:main:main`. Because 30 minutes exceeds Gemini's ~5-minute implicit prompt-cache TTL, every run is a 100% cache miss re-sending the entire `agent:main:main` transcript.
- **Fix:** Always disable `Proactive check (main)` (`openclaw cron list --all` → `openclaw cron disable <id>`).

### Interactive shell `GEMINI_API_KEY` hides `~/.openclaw/.env` updates
- **Symptom:** After updating `~/.openclaw/.env` and restarting the gateway, `openclaw models status` in your terminal still displays the old API key.
- **Cause:** If `GEMINI_API_KEY` is exported in `~/.bashrc` or `~/.zshrc`, CLI invocations inherit the shell variable, even though the background `ai.openclaw.gateway` LaunchAgent reads `~/.openclaw/.env`.
- **Fix:** Verify the gateway's effective key with:
  ```zsh
  env -u GEMINI_API_KEY openclaw models status | grep "google effective"
  ```

### Google AI Studio: Tier 1 vs. Free Tier & Dedicated Spend Cap
- **Gotcha:** Free-tier AI Studio keys have tight rate limits (easily hit by multi-tool agent turns) and allow Google to use prompts for model improvement.
- **Fix:** Create a **dedicated Tier 1 paid project** (e.g. `household`) with a monthly spend cap at [https://ai.studio/spend](https://ai.studio/spend) (e.g. $10–$15/mo) so private household data stays under paid privacy terms and spend is isolated from other projects.

### Google OAuth "Testing" mode 7-day token expiry
- **Symptom:** Gmail blocker monitoring stops working after 7 days with `invalid_grant: Token has been expired or revoked`.
- **Cause:** Google Cloud OAuth apps left in **Testing** publishing status automatically expire refresh tokens after 7 days.
- **Fix:** Switch Publishing Status to **In production** in Google Cloud Console and re-run `.venv/bin/hh gmail auth` once. As a safety net, `hh monitor run` proactively verifies OAuth credentials on every 15-minute run and sends a deduplicated **"Gmail Re-Auth Needed"** push alert if refresh ever fails.

### Apple APNs rejects invalid VAPID subjects (`403 BadJwtToken`)
- **Symptom:** iOS Web Push delivery fails with `403 BadJwtToken`.
- **Cause:** Apple APNs requires the VAPID `subject` claim in `data/vapid_keys.json` to be a real HTTPS origin (like `https://<host>.ts.net`) or real `mailto:` address — never `@localhost` or `.example`.
- **Fix:** `hh-web` automatically records the valid Tailscale HTTPS origin on the first `/api/push/subscribe` request. When migrating to a new host, skip copying `data/vapid_keys.json` so the new host generates a fresh keypair for its URL.

### Moving or renaming the repository directory
- **Symptom:** `hh-web`, `hh-mcp`, or cron jobs fail with `ENOENT` or broken shebangs after moving the repo folder.
- **Fix:**
  1. Recreate `.venv` (`rm -rf .venv && uv sync --extra dev`).
  2. Re-run `.venv/bin/hh web stop && rm -f ~/Library/LaunchAgents/com.household.web.plist && .venv/bin/hh web start` (which re-renders `deploy/com.household.web.plist` with the new path).
  3. Re-run `openclaw mcp set household ...` and `openclaw gateway restart`.
  4. Update `--command` and `--command-cwd` on all four Household cron jobs (`Email blocker monitor`, `Task reminders`, `Morning briefing`, `Daily SQLite backup`) via `openclaw cron edit`.

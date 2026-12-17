# Installing Household (Native Linux & macOS)

> **TL;DR — What you'll do & how long it takes:**
> - **Core server + private HTTPS (~5–10 minutes):** Install `uv` and Tailscale → clone repo → `uv sync` → `.venv/bin/hh init` → `.venv/bin/hh web start` → `tailscale serve --bg 8787`.
> - **Optional AI Agent & monitors (+5–10 minutes):** Install Node 24 + OpenClaw, store your Gemini API key, set the minimal tool profile, and register the MCP server + zero-LLM crons *(or skip OpenClaw and run `hh monitor loop`)*.

This guide covers a native installation of **Household** directly on a **Linux or macOS** host (without Docker).

> **Looking for Docker / Synology NAS?** See [INSTALL-DOCKER.md](INSTALL-DOCKER.md). For shared setup (phone PWA, read-only Gmail, and production gotchas), see [INSTALL.md](INSTALL.md).

---

## 1. Prerequisites

- **Linux or macOS** (`x86_64` or `arm64`)
- **Python 3.11+ & `uv`** (the fast Python package manager — [astral.sh/uv](https://docs.astral.sh/uv/) or `brew install uv`)
- **Tailscale** — new to Tailscale? See [Private HTTPS with Tailscale](INSTALL.md#private-https-with-tailscale-free-personal-plan) in [INSTALL.md](INSTALL.md) (free personal plan, MagicDNS + HTTPS Certificates enabled)
- **Optional — for the conversational AI Agent:**
  - **Node.js v24 LTS+** (`brew install node` on macOS, or NodeSource / system package on Linux)
  - **OpenClaw** (the optional AI agent runtime: `npm install -g openclaw`)
  - **Google AI Studio API key** (Tier 1 paid billing recommended; see [INSTALL.md — Known Glitches & Gotchas](INSTALL.md#known-glitches--gotchas), or [AGENT_INSTALL.md](AGENT_INSTALL.md) to use Claude, OpenAI, Ollama, or an existing OpenClaw installation)
- **Optional — for development:** Jujutsu (`jj`) or `git`

---

## 2. Clone & Install Python Environment

```sh
mkdir -p ~/src
git clone https://github.com/steven807/household.git
cd household
export REPO_DIR="$(pwd)"
uv sync --extra dev
.venv/bin/pytest -v

# Interactive onboarding wizard (creates data/household_config.json, SQLite DB, and Web Push VAPID keys)
.venv/bin/hh init
```

> **Note:** Never copy `.venv/` between different OSes or CPU architectures (`arm64` vs. `x86_64`) — always run `uv sync --extra dev` fresh on the target machine.
>
> **Household config:** `hh init` writes `data/household_config.json` (see `deploy/household_config.example.json`) with your configured `"members"` and `"admin"`. The `"Shared"` scope is always built-in.

---

## 3. Start `hh-web` as a Background Service + Tailscale HTTPS

1. Install and start `hh-web` (automatically installs a **systemd user service** from `deploy/household-web.service` on Linux, or a macOS **LaunchAgent** from `deploy/com.household.web.plist` on macOS):
   ```sh
   .venv/bin/hh web start
   .venv/bin/hh web status
   curl -s http://127.0.0.1:8787/api/health
   # -> {"status":"ok"}
   ```
   *(On Linux, run `loginctl enable-linger "$USER"` once so the user service stays up after logout. If you install OpenClaw via `nvm` or another non-standard path, add `Environment=OPENCLAW_BIN=/path/to/openclaw` to `~/.config/systemd/user/household-web.service`. On other OSes, run `.venv/bin/hh-web` directly.)*
2. Expose `127.0.0.1:8787` over HTTPS **only** to your private Tailscale tailnet:
   ```sh
   tailscale serve --bg 8787
   tailscale serve status
   ```
3. **Open Household:** Even before setting up any phones, you can open `http://127.0.0.1:8787` (on the host) or `https://<your-host>.<your-tailnet>.ts.net` (in any browser on your tailnet) and start using the app right away — start with [Walkthroughs](WALKTHROUGHS.md) (or browse the [User Guide](USER_GUIDE.md)). When you're ready to add phones with push notifications, continue with **[Phone App (PWA) & Push Setup](INSTALL.md#phone-app-pwa--push-alerts-ios--android)** (or share [PHONE_SETUP.md](PHONE_SETUP.md) with household members).

---

## 4. Configure OpenClaw (Optional AI Agent + Zero-LLM Monitors)

> Already have OpenClaw installed on this host? See [AGENT_INSTALL.md — Connecting to an Existing OpenClaw Installation](AGENT_INSTALL.md#connecting-to-an-existing-openclaw-installation).

1. **Store your Gemini API key** in `~/.openclaw/.env` (`0600` permissions — works in both `bash` and `zsh`; using Claude, OpenAI, or Ollama instead? See [AGENT_INSTALL.md — Switch models in OpenClaw](AGENT_INSTALL.md#option-a-switch-models-in-openclaw-native-linux--macos)):
   ```sh
   mkdir -p ~/.openclaw/workspace
   printf "Paste GEMINI_API_KEY: " && stty -echo && read -r NEW_KEY && stty echo && echo ""
   printf 'GEMINI_API_KEY=%s\n' "$NEW_KEY" > ~/.openclaw/.env
   chmod 600 ~/.openclaw/.env
   unset NEW_KEY
   ```
2. **Set models and the lean tool profile** *(critical for cost & security — see [Known Glitches & Gotchas](INSTALL.md#known-glitches--gotchas))*:
   ```sh
   openclaw models set google/gemini-4-hydrogen
   openclaw models fallbacks add google/gemini-4-neon
   openclaw config set agents.defaults.modelPolicy.allow '["google/*"]' --strict-json
   openclaw config set tools.profile '"minimal"' --strict-json
   openclaw config set tools.alsoAllow '["household__*","web_search"]' --strict-json
   ```
3. **Register the `household` MCP (Model Context Protocol) tool server** and start the gateway:
   ```sh
   openclaw mcp set household "{\"command\":\"$REPO_DIR/.venv/bin/hh-mcp\",\"cwd\":\"$REPO_DIR\",\"env\":{\"HOUSEHOLD_HOME\":\"$REPO_DIR\"}}"
   openclaw gateway start
   ```
4. **Disable OpenClaw's built-in `Proactive check (main)` cron** (if present) so it doesn't burn tokens every 30 minutes:
   ```sh
   openclaw cron list --all
   # If "Proactive check (main)" is listed and enabled:
   openclaw cron disable <job-id>
   ```
5. **Schedule the four zero-LLM Household background jobs** (either via OpenClaw cron below, or by running `.venv/bin/hh monitor loop` as a background service):
   ```sh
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

> **Skipping OpenClaw?** You can still get automated reminders, Morning Briefings, Gmail blocker checks, and daily backups without installing Node or OpenClaw by running `.venv/bin/hh monitor loop` in the background (for example, as a second `systemd` user unit with `ExecStart={{REPO_DIR}}/.venv/bin/hh monitor loop`).

---

## Native-Specific Gotchas

### Interactive shell `GEMINI_API_KEY` hides `~/.openclaw/.env` updates
- **Symptom:** After updating `~/.openclaw/.env` and restarting the gateway, `openclaw models status` in your terminal still displays the old API key.
- **Cause:** If `GEMINI_API_KEY` is exported in `~/.bashrc` or `~/.zshrc`, CLI invocations inherit the shell variable, even though the background OpenClaw service reads `~/.openclaw/.env`.
- **Fix:** Verify the gateway's effective key with:
  ```sh
  env -u GEMINI_API_KEY openclaw models status | grep "google effective"
  ```

### Moving or renaming the repository directory
- **Symptom:** `hh-web`, `hh-mcp`, or cron jobs fail with `ENOENT` or broken shebangs after moving the repo folder.
- **Fix:**
  1. Re-run `uv sync --extra dev` inside the new directory so `.venv/bin/*` shebangs point to the new path.
  2. Re-run `.venv/bin/hh web stop` and `.venv/bin/hh web start` (after removing the old LaunchAgent plist / systemd unit so it re-renders with the new path).
  3. Update the `household` MCP server command (`openclaw mcp set household ...`) and cron `--command-cwd` paths.

---

## Next Steps
- [Phone Setup Guide (iOS & Android)](PHONE_SETUP.md)
- [Strictly Read-Only Gmail Integration](INSTALL.md#strictly-read-only-gmail-integration-optional)
- [Known Glitches & Gotchas](INSTALL.md#known-glitches--gotchas)

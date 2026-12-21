# Installing Household with Docker

> **TL;DR — What you'll do & how long it takes:**
> - **Option 1 (Quick Try):** ~2 minutes — clone repo, run `docker compose up --build`, open `http://localhost:8787`. No Tailscale, Gmail, or API keys needed.
> - **Option 2 (Full NAS / Linux Server):** ~10–15 minutes — enable Tailscale MagicDNS/HTTPS, create data folders, fill in `.env` (`TS_AUTHKEY` + optional `GEMINI_API_KEY`), and run `docker compose up -d --build` *(first image build takes ~3–5 min on a NAS; subsequent code updates take ~15s)*.

Household runs cleanly in containers on **Linux servers, Synology / QNAP NAS devices, or macOS/Windows Docker Desktop** — with no host Python or Node.js installation required.

> Prefer a native install on Linux or macOS without Docker? See [INSTALL-NATIVE.md](INSTALL-NATIVE.md). For shared setup (phone PWA, read-only Gmail, and production gotchas), see [INSTALL.md](INSTALL.md).

---

## Option 1: Quick Try (Core Web & Mobile App)

To try Household's task, project, dependency, checklist, and mobile web app (PWA — Progressive Web App) experience in under a minute with zero API keys:

```sh
git clone https://github.com/steven807/household.git
cd household
HOUSEHOLD_MEMBERS="Alice,Bob" docker compose up --build
```

Then open **`http://localhost:8787`** in your web browser — you can start using Household right away without setting up a phone first (start with [Walkthroughs](WALKTHROUGHS.md) or browse the [User Guide](USER_GUIDE.md)).

- State is persisted in the `household-data` Docker volume (`/data`).
- `HOUSEHOLD_MEMBERS` auto-creates `data/household_config.json` on first boot (and never overwrites an existing config).
- You can also run CLI commands inside the container:
  ```sh
  docker compose exec household hh next
  ```
- To enable background reminders, Morning Briefing, and daily SQLite hot backups alongside the core container, add the `scheduler` profile:
  ```sh
  docker compose --profile scheduler up -d --build
  ```

### Accessing the container from your phone (why HTTPS / Tailscale matters)

- **Same computer (`http://localhost:8787`):** Works out of the box — browsers treat `localhost` as a secure context, so the PWA and Service Worker work locally.
- **Phone on home Wi-Fi (`http://<your-host-ip>:8787`):** Loads in a regular browser tab while on home Wi-Fi, **but** iOS Safari and Android Chrome require **HTTPS** for Service Workers, offline caching, Home Screen PWA installation, and Web Push alerts — and plain LAN IPs stop working away from home.
- **Phone anywhere with Tailscale (recommended):** Because `docker-compose.yml` publishes port `8787` on your host, if Tailscale is already installed on that host (with MagicDNS and HTTPS Certificates enabled in the Tailscale admin console), run:
  ```sh
  tailscale serve --bg 8787
  ```
  Open the resulting `https://<host>.<tailnet>.ts.net` URL on your phone (with Tailscale connected) to install Household to your Home Screen (iOS: **Share → Add to Home Screen**; Android Chrome: **⋮ → Install app**) and enable Push Alerts. *(Tip: once Tailscale Serve is running, you can change the port mapping in `docker-compose.yml` to `127.0.0.1:8787:8787` so it isn't exposed on your local LAN. Any other HTTPS reverse proxy like Caddy or Nginx works the same way.)*

---

## Option 2: Full Self-Hosted Stack (Synology NAS / Linux Server)

For an always-on NAS or headless Linux server (tested on a Synology DS920+ with Container Manager), [deploy/docker-compose.nas.yml](../deploy/docker-compose.nas.yml) runs the complete stack in three memory-capped containers:

1. **`tailscale`** (`mem_limit: 128m`) — bundled Tailscale HTTPS container (`https://<TS_HOSTNAME>.<tailnet>.ts.net`) using [deploy/tailscale-serve.json](../deploy/tailscale-serve.json). Requires no host Tailscale package and opens no router ports.
2. **`household`** (`target: full`, `mem_limit: 2048m`) — runs `hh-web` plus a minimal `openclaw gateway` (the optional AI agent runtime, configured with `tools.profile = "minimal"`, `alsoAllow = ["household__*", "web_search"]`, `hh-mcp` registered, inference offloaded to Gemini by default — or [another provider](AGENT_INSTALL.md#using-a-non-gemini-model-claude-openai-ollama-or-direct-mcp)).
3. **`scheduler`** (`mem_limit: 256m`) — runs `hh monitor loop` for 5-minute reminders & Morning Briefing, 15-minute read-only Gmail blocker checks (when Gmail tokens are present), optional daily inbox scan, and daily verified SQLite hot backups (`--keep 14`).

### Setup Steps

0. **Tailscale prerequisite:** New to Tailscale? Follow the 3-minute [Private HTTPS with Tailscale](INSTALL.md#private-https-with-tailscale-free-personal-plan) setup in [INSTALL.md](INSTALL.md) (ensuring **MagicDNS** and **HTTPS Certificates** are enabled in the Tailscale Admin Console).
1. **Prepare the project directory** on a **local** filesystem (e.g., `/volume1/docker/household` on Synology — never an NFS or SMB mount, as SQLite Write-Ahead Logging (WAL) requires local file locking). [Dockerfile](../Dockerfile) creates a dedicated non-root `household` user with UID `1000`, so make the mounted data directories writable by UID `1000` (even if your host account uses a different UID, such as `1026` on Synology DSM):
   ```sh
   git clone https://github.com/steven807/household.git
   cd household
   mkdir -p nas-data/data nas-data/exports tailscale-state openclaw-state
   # On Linux:
   sudo chown -R 1000:1000 nas-data openclaw-state && chmod 700 openclaw-state
   # On Synology DSM (if you prefer not to chown):
   # chmod 777 nas-data nas-data/data nas-data/exports && chmod 1777 openclaw-state
   cp deploy/env.nas.example .env
   ```
2. **Edit `.env`** (`chmod 600 .env`):
   - `TS_AUTHKEY` — generate a non-ephemeral auth key in **Tailscale Admin Console → Settings → Keys**. Once the container enrolls on first boot, its credentials persist in `tailscale-state/`.
   - `TS_HOSTNAME` — the private Tailscale hostname for this instance (e.g. `household`).
   - `HOUSEHOLD_MEMBERS` / `HOUSEHOLD_ADMIN` / `TZ` — comma-separated member names and default timezone (standard IANA name like `America/Los_Angeles`), auto-initialized on first boot so you don't need to run interactive `hh init` inside Docker (ignored once `nas-data/data/household_config.json` exists).
   - `GEMINI_API_KEY` — optional Google AI Studio key (Tier 1 paid project with a monthly spend cap at `https://ai.studio/spend` recommended). Leave blank to run without the conversational Agent, or see [AGENT_INSTALL.md — Switch models in Docker](AGENT_INSTALL.md#option-b-switch-models-in-docker-deploydocker-composenasyml) to use Claude, OpenAI, or Ollama instead.
   - `HOUSEHOLD_INBOX_SCAN_MEMBER` — optional member name for the daily pre-filtered Gmail inbox scan.
3. **Optional — Read-Only Gmail Integration:**
   - Follow [Strictly Read-Only Gmail Integration](INSTALL.md#strictly-read-only-gmail-integration-optional) on a laptop with a browser to authorize `data/gmail_credentials.json` and `data/gmail_token_<member>.json`, copy them (plus any `data/gmail_policy.json`) into `nas-data/data/`, and ensure UID `1000` can read/refresh them (`sudo chown 1000:1000 nas-data/data/gmail_*.json` on Linux, or `chmod 666 nas-data/data/gmail_token_*.json && chmod 644 nas-data/data/gmail_credentials.json nas-data/data/gmail_policy.json` on Synology).
4. **Build and start the stack:**
   ```sh
   docker compose --env-file .env -f deploy/docker-compose.nas.yml up -d --build
   ```
   *(On Synology DSM, you can either run this via **Container Manager → Projects** or `sudo /usr/local/bin/docker compose --env-file .env -f deploy/docker-compose.nas.yml up -d --build` over SSH.)*
5. **Open Household (Browser & Phones):**
   - Even before setting up any phones, you can open `https://<TS_HOSTNAME>.<your-tailnet>.ts.net` in any desktop web browser on your tailnet and start using the app right away *(the very first HTTPS request takes ~10–15 seconds while Tailscale provisions a Let's Encrypt certificate; on low-power NAS hardware, `openclaw gateway` may also take ~35–45 seconds after container start before the **Agent** tab is ready)*.
   - Start with [Walkthroughs](WALKTHROUGHS.md) to try your first project, checklists, and shared lists (or browse the [User Guide](USER_GUIDE.md)), and follow [PHONE_SETUP.md](PHONE_SETUP.md) to add Household to your iOS or Android Home Screen with Push Alerts.

### Rebuilding & Migrating Data

- **Fast code rebuilds:** [Dockerfile](../Dockerfile) caches Python dependencies (`core-base`) and Node.js 24 + OpenClaw (`full-base`) *before* `COPY src/ ./src/`. The initial build takes ~2–3 minutes; subsequent code/UI rebuilds reuse those cached layers and finish in ~10–15 seconds.
- **Migrating an existing database:** Create a clean SQLite hot backup (`hh backup run` or Python `sqlite3.Connection.backup`), stop `household` and `scheduler`, copy `household.db`, `household_config.json`, and any `gmail_*.json` files into `nas-data/data/` (**skip `vapid_keys.json`** — the Web Push signing keypair — so the new host generates keys matching its own Tailscale HTTPS origin), make sure UID `1000` can write `household.db` and `gmail_token_*.json` (`sudo chown 1000:1000 ...` or `chmod 666 ...`), and start the containers back up.
- **Running CLI commands against the container:**
  ```sh
  docker compose --env-file .env -f deploy/docker-compose.nas.yml exec household hh next
  ```
  *(On Synology DSM, `/var/run/docker.sock` is root-owned, so prefix with `sudo /usr/local/bin/docker`. See [CLI.md](CLI.md) for the full command guide and shell alias examples.)*

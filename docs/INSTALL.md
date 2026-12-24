# Installing & Configuring Household

> **TL;DR — What to expect & how long it takes:**
> - **Quick local trial (Docker):** ~2 minutes — one command, no accounts or API keys (`http://localhost:8787`).
> - **Full private server (Docker/NAS or Native Linux/macOS):** ~10–15 minutes — install Household + free Tailscale HTTPS (optional: add a Gemini or other LLM API key for the conversational AI Agent — see [AGENT_INSTALL.md](AGENT_INSTALL.md)).
> - **Each phone (iOS or Android):** ~2 minutes — install Tailscale, add to Home Screen, tap **Enable Alerts**.
> - **Optional read-only Gmail:** +5–10 minutes one-time Google Cloud OAuth setup.

Household runs on **Linux, macOS, or Docker/NAS** with zero cloud hosting requirements. *(For ongoing day-2 maintenance — backups, restores, upgrades, logs, and host migration — see [ADMIN.md](ADMIN.md).)*

## How the Install Guides Fit Together

This page is the **starting hub** for shared setup, and branches briefly to your platform-specific guide in Step 2:

```mermaid
flowchart TD
    S0["Start here (INSTALL.md)"] --> Q{"Just trying locally?"}
    Q -- "Yes (~2 min)" --> QT["INSTALL-DOCKER.md: Option 1 Quick Try"]
    QT --> DONE1["Open http://localhost:8787"]
    Q -- "No (full server)" --> TS["Step 1 (this page): Set up free Tailscale HTTPS"]
    TS --> PATH{"Step 2: Choose platform"}
    PATH -- "Docker / NAS" --> DOCK["INSTALL-DOCKER.md: Option 2 Full Stack"]
    PATH -- "Native Linux / macOS" --> NAT["INSTALL-NATIVE.md"]
    DOCK --> BACK["Step 3 (back here): Add phones & push alerts"]
    NAT --> BACK
    BACK --> OPT["Optional (this page): Work-phone Funnel auth or Read-only Gmail"]
```

1. **Step 1 (this page):** Set up [Private HTTPS with Tailscale](#private-https-with-tailscale-free-personal-plan) *(skip if you only want the 2-minute local Docker Quick Try)*.
2. **Step 2 (branch to one guide below):** Install and start your Household server using **either** Docker or Native Linux/macOS:

| Method | Best For | Guide |
| --- | --- | --- |
| **Docker / Docker Compose** | Fastest 1-command trial, Synology / QNAP NAS, or headless Linux servers (includes an optional bundled Tailscale HTTPS container, built-in scheduler, and optional OpenClaw AI agent) | **[INSTALL-DOCKER.md](INSTALL-DOCKER.md)** |
| **Native Host (Linux / macOS)** | Direct install via the `uv` Python package manager, `hh init`, and `systemd` (Linux) / `LaunchAgent` (macOS) background services | **[INSTALL-NATIVE.md](INSTALL-NATIVE.md)** |

3. **Step 3 (come back to this page):** Finish with [Phone App (PWA) & Push Alerts](#phone-app-pwa--push-alerts-ios--android) (and optionally [VPN-free work-phone auth](#optional-reaching-household-without-a-vpn-tailscale-funnel--lightweight-auth) or [Read-Only Gmail](#strictly-read-only-gmail-integration-optional)).

---

## Private HTTPS with Tailscale (Free Personal Plan)

Household is designed to stay private — never exposed to the public internet — while still being reachable from your phones on Wi-Fi or cellular with real HTTPS certificates (which iOS Safari and Android Chrome require to install a website as a **Progressive Web App (PWA)** — a Home Screen app with offline caching and native push notifications).

The easiest way to do this is **[Tailscale](https://tailscale.com/)** (a free personal encrypted mesh VPN that links your own devices privately with zero router port-forwarding):

1. **Create a free Tailscale account** at [tailscale.com](https://tailscale.com/) (sign in with Apple, Google, Microsoft, or GitHub).
2. **Enable MagicDNS and HTTPS Certificates** in the [Tailscale Admin Console → DNS](https://login.tailscale.com/admin/dns):
   - Turn on **MagicDNS** (this assigns your private Tailscale network — called a *tailnet* — a private domain like `tail12345.ts.net`, shown at the top of the DNS page).
   - Scroll down and click **Enable HTTPS** so Tailscale can automatically issue free Let's Encrypt TLS certificates for `https://<machine>.<your-tailnet>.ts.net`.
3. **Connect your host:**
   - **Docker full stack:** Generate a non-ephemeral auth key in [Tailscale Admin Console → Settings → Keys](https://login.tailscale.com/admin/settings/keys) and paste it as `TS_AUTHKEY` in `.env` (no host Tailscale install needed).
   - **Native Linux / macOS (or Docker Quick Try):** Install Tailscale on your host ([tailscale.com/download](https://tailscale.com/download)), sign in, and run `tailscale serve --bg 8787`.
4. **Invite other household members (optional):** In [Tailscale Admin Console → Users](https://login.tailscale.com/admin/users), click **Invite external users** so each member can join your tailnet on their phone.

*(Tailscale is recommended, not mandatory: you can try Household locally at `http://localhost:8787` without Tailscale, or front port `8787` with any other HTTPS reverse proxy such as Caddy or Nginx.)*

### Optional: Reaching Household Without a VPN (`tailscale funnel` + Lightweight Auth)

If a device cannot install Tailscale or a VPN (for example, a managed work phone), you can expose Household over **Tailscale Funnel** — Tailscale's built-in feature for forwarding public HTTPS traffic to your server, still with **zero router port-forwarding** — protected by Household's optional lightweight passphrase auth (disabled by default):

1. **Enable web auth *before* turning on Funnel:**
   ```sh
   # Native (or prefix with `docker compose --env-file .env -f deploy/docker-compose.nas.yml exec household`)
   hh web auth enable --passphrase "your-memorable-passphrase" --trust-tailnet
   ```
   - **Choose your own passphrase *(recommended)*:** Passing `--passphrase` with a memorable 3–4 word phrase (8+ characters) is easy to remember and type on a phone, while staying well protected by `scrypt` hashing and login rate-limiting. *(If you omit `--passphrase`, Household auto-generates a random high-entropy token — great if you plan to paste it or use the one-tap `#token=...` link, though less convenient to type by hand.)*
   - Only the salted `scrypt` hash is stored in gitignored `data/web_auth.json` (`0600`), and the setting takes effect immediately with no restart.
   - **`--trust-tailnet`** *(recommended with Tailscale Funnel)*: devices already on your private Tailscale tailnet skip the login screen automatically, while non-Tailscale Funnel devices sign in once. This is opt-in (off by default) for safety: `hh-web` runs uvicorn with `proxy_headers=False` and requires **all three** of: (1) TCP peer IP is loopback (`127.0.0.1`/`::1`) or listed in `HOUSEHOLD_TRUSTED_PROXIES` (comma-separated IPs/CIDRs), (2) `Tailscale-Funnel-Request` header is absent, and (3) `Tailscale-User-Login` is non-empty. Non-Tailscale reverse proxies (Cloudflare Tunnel, Caddy, Nginx) forward client headers by default — so **omit `--trust-tailnet`** if you aren't using Tailscale Funnel.
   - If an existing `data/web_auth.json` becomes unreadable or corrupted, `hh-web` **fails closed with HTTP `503`** rather than silently disabling authentication.
2. **Enable Funnel on Tailscale:**
   - Enable **Funnel** once in the [Tailscale Admin Console → Access Controls](https://login.tailscale.com/admin/acls) if not already enabled.
   - **Native host:** run `tailscale funnel --bg 8787`.
   - **Docker / NAS full stack:** set `TS_SERVE_CONFIG_FILE=./tailscale-funnel.json` in `.env` and recreate the `tailscale` container (`docker compose --env-file .env -f deploy/docker-compose.nas.yml up -d tailscale`).
3. **Sign in once on the non-VPN phone:**
   - Open `https://<your-host>.<your-tailnet>.ts.net` (or paste the one-tap `#token=<passphrase>` link printed by `hh web auth enable`) and enter the household passphrase.
   - The passphrase itself is **never stored on the phone** — `hh-web` sets an `HttpOnly; SameSite=Lax; Secure` HMAC-signed session cookie (30-day TTL with automatic sliding renewal) and rate-limits failed login attempts.
   - If a phone is ever lost, run `hh web auth rotate` to immediately sign out all active sessions.

---

## Phone App (PWA) & Push Alerts (iOS & Android)

Once the backend is running, you can already open and use Household from any web browser (`http://localhost:8787` locally or `https://<your-host>.<your-tailnet>.ts.net` over Tailscale — start with [Walkthroughs](WALKTHROUGHS.md) or browse the [User Guide](USER_GUIDE.md)). To also install it as a standalone Home Screen app (Progressive Web App) on each household member's phone with native push alerts:

1. Open `https://<your-host>.<your-tailnet>.ts.net` in **Safari** (iOS) or **Chrome** (Android).
2. Install it to your Home Screen:
   - **iOS (Safari):** tap **Share → Add to Home Screen**.
   - **Android (Chrome):** tap **⋮ → Install app** (or **Add to Home screen → Install**).
3. Open the installed Home Screen app, tap **⚙ Preferences**, select your name, and tap **Enable Alerts**.
4. **Recommended iOS notification settings** (so alerts don't disappear before you see them): open iPhone **Settings → Notifications → Household**, enable **Lock Screen**, **Notification Center**, and **Sounds**, and change **Banner Style** from **Temporary** to **Persistent** so banners stay on screen until tapped or swiped away.

---

## Location / Places & Geofency Webhook (Optional)

If you want to hide location-specific projects and tasks (such as `Home`-only chores) when you are away, Household supports an optional, privacy-preserving Geofency webhook. The UI stays hidden until each device enables **Location / Places** in **⚙ Preferences**.

1. **Requires HTTPS reachable from your phone (e.g., Tailscale Funnel):**
   Because iOS triggers geofence webhooks in the background even when Tailscale VPN is off, use **Tailscale Funnel** (with lightweight web auth enabled as above). `POST /api/webhooks/geofency` bypasses the session cookie check and enforces its own per-member secret token and rate limiter.
2. **Generate a per-member token** (stored SHA-256 hashed in `data/webhooks.json`, mode `0600` — separate from `household_config.json`):
   ```bash
   hh presence token set <member>
   ```
3. **Configure Geofency on the phone** (under your zone → **Webhook**):
   - **URL:** `https://<your-host>.<your-tailnet>.ts.net/api/webhooks/geofency`
   - **Post Format:** `POST` (JSON or form-encoded — both are accepted)
   - **Username:** `<member>` *(or blank)*
   - **Password:** `<token printed above>` *(HTTP Basic Auth keeps the secret out of URL logs; `Authorization: Bearer` and `?token=` are also accepted)*
   - Ensure iOS **Settings → Geofency** has **Location: Always**, **Precise Location: On**, and **Background App Refresh: On**.
4. **Customize places (optional):** By default, Household defines `[{"slug": "home", "label": "Home"}]`. Add a `"places"` list to `data/household_config.json` (e.g., `[{"slug": "home", "label": "Home"}, {"slug": "work", "label": "Work"}]`) to track additional zones.
5. **Verify:** Run `hh presence status` and `hh presence log -n 20` after testing enter/exit. GPS coordinates, addresses, and Wi-Fi identifiers sent by Geofency are discarded immediately and never persisted.

---

## Strictly Read-Only Gmail Integration (Optional)

Only **one** Google Cloud project and OAuth client (`data/gmail_credentials.json`) is needed for the entire household. OAuth lets each member grant strictly read-only Gmail access via a one-time Google sign-in without ever sharing their Google password; each member authorizes their own account separately so personal emails stay private.

1. In [Google Cloud Console](https://console.cloud.google.com/), create a single project, enable the **Gmail API**, and configure **Google Auth Platform → Audience** (OAuth consent screen).
2. **Set Publishing Status to `In production`** (you do *not* need to submit for Google App Verification for personal use — up to 100 personal users can authorize against your project, and this prevents 7-day refresh-token expiry).
   - *(If you leave Publishing Status in `Testing`, you must add each household member's Gmail address under **Test users**, and tokens will expire every 7 days.)*
3. Create an **OAuth Client ID** of type **Desktop app**, download the JSON, and save it as `data/gmail_credentials.json` (`chmod 600`).
4. Authorize read-only access (`gmail.readonly` only) **once per household member** who wants Gmail integration. This one-time OAuth step opens a browser window, so run it on a machine with a browser:
   ```sh
   .venv/bin/hh gmail auth --member Alice
   .venv/bin/hh gmail auth --member Bob
   ```
   - Each member signs into their own Google account in the browser window. *(On the unverified personal app warning screen, click **Advanced → Go to `<app>` (unsafe) → Continue**.)*
   - Tokens are saved separately as `data/gmail_token_<member>.json` with `0600` permissions.
   - **Headless server or Docker/NAS (without Python on the server):** Clone the repo on a laptop, run `uv sync`, save `data/gmail_credentials.json`, run `.venv/bin/hh gmail auth --member <Name>`, and copy `gmail_credentials.json` + `gmail_token_<name>.json` (plus any `gmail_policy.json`) into your server's `data/` directory (or `nas-data/data/` for Docker). For Docker, make sure UID `1000` inside the container can read and refresh the token files (`sudo chown 1000:1000 nas-data/data/gmail_*.json` on Linux, or `chmod 666 nas-data/data/gmail_token_*.json && chmod 644 nas-data/data/gmail_credentials.json nas-data/data/gmail_policy.json` on Synology).
5. Verify who is connected:
   ```sh
   hh gmail status
   ```
   - **Privacy & routing:** Agent searches (`gmail_search_readonly` and `gmail_get_message_readonly`, both of which require `member`), PWA query previews, and personal-scope email blockers only read that member's own mailbox. `Shared` email blockers check all connected mailboxes.

### Daily Inbox Scan (Optional)

Each connected member can optionally run a daily pre-filtered Gmail scan (`hh monitor inbox`) that surfaces new actionable tasks (not already in their personal or `Shared` tasks) tagged `#daily-update`:

1. **Preview with `--dry-run` first:**
   ```sh
   hh monitor inbox --member Alice --dry-run
   ```
   - Uses `in:inbox category:primary newer_than:2d` by default, strips HTML boilerplate and quoted reply threads, frames email text as `<untrusted_email_content>` (strictly additive task creation only), and records scanned `message_id`s in `household.db` (`processed_emails`) so already-scanned emails are skipped with **zero LLM calls** on quiet days.
2. **Customize noise filters (`data/gmail_policy.json`):**
   ```sh
   cp deploy/gmail_policy.example.json data/gmail_policy.json
   chmod 600 data/gmail_policy.json
   ```
   Edit `exclude_queries`, `ignore_senders`, and `ignore_subjects` to filter out high-volume newsletters or automated notifications.
3. **Enable daily scheduling:**
   - **Docker:** Set `HOUSEHOLD_INBOX_SCAN_MEMBER=Alice` (and optional `HOUSEHOLD_INBOX_SCAN_TIME=07:30`) in `.env`.
   - **Native host:** Add an OpenClaw cron (`openclaw cron add "Daily inbox scan (Alice)" --cron "30 7 * * *" --tz "America/Los_Angeles" --command "$REPO_DIR/.venv/bin/hh monitor inbox --member Alice" --command-cwd "$REPO_DIR"`).

---

## Known Glitches & Gotchas

Real issues hit in production and how to avoid them:

### OpenClaw `tools.profile = "coding"` token bloat & MCP wildcard syntax *(Native installs only)*
- **Note:** The Docker `full` entrypoint sets this automatically; only native installs need manual configuration.
- **Symptom:** Every single LLM call sends ~38,000+ input tokens even on a brand-new empty session (`effective session tool catalog contains 81 tools`), burning budget fast.
- **Cause:** OpenClaw (the optional AI agent runtime) defaults to `tools.profile = "coding"`, which loads ~60 unused shell/filesystem/git/browser tools on top of Household's 28 **MCP (Model Context Protocol)** tools.
- **Fix:** Set `tools.profile` to `"minimal"` and `tools.alsoAllow` to `["household__*", "web_search"]`.
- **Gotcha:** Passing `"household"` in `tools.alsoAllow` does **not** expose the MCP server's tools (`mcp: 0 loaded`). You **must** use the double-underscore wildcard **`"household__*"`**. This cuts per-call input tokens by ~70% and removes shell/filesystem access from the Household agent.

### OpenClaw `Proactive check (main)` cron silently burns millions of tokens *(Native installs only)*
- **Note:** Fresh Docker `full` containers do not enable this cron; check it on native or pre-existing OpenClaw installs.
- **Symptom:** Millions of input tokens consumed overnight with no user chat activity.
- **Cause:** OpenClaw's built-in `Proactive check (main)` cron fires every 30 minutes against `agent:main:main`. Because 30 minutes exceeds Gemini's ~5-minute implicit prompt-cache TTL, every run is a 100% cache miss re-sending the entire transcript.
- **Fix:** Always disable `Proactive check (main)` (`openclaw cron list --all` → `openclaw cron disable <id>`).

### Google AI Studio: Tier 1 vs. Free Tier & Dedicated Spend Cap
- **Gotcha:** Free-tier AI Studio keys have tight rate limits (easily hit by multi-tool agent turns) and allow Google to use prompts for model improvement.
- **Fix:** Create a **dedicated Tier 1 paid project** (e.g. `household`) with a monthly spend cap at [https://ai.studio/spend](https://ai.studio/spend) (e.g. $10–$15/mo) so private household data stays under paid privacy terms and spend is isolated from other projects.

### Google OAuth "Testing" mode 7-day token expiry
- **Symptom:** Gmail blocker monitoring stops working after 7 days with `invalid_grant: Token has been expired or revoked`.
- **Cause:** Google Cloud OAuth apps left in **Testing** publishing status automatically expire refresh tokens after 7 days.
- **Fix:** Switch Publishing Status to **In production** in Google Cloud Console and re-run `hh gmail auth` once. As a safety net, `hh monitor run` proactively verifies OAuth credentials on every 15-minute run and sends a deduplicated **"Gmail Re-Auth Needed"** push alert if refresh ever fails.

### Apple APNs rejects invalid VAPID subjects (`403 BadJwtToken`)
- **Symptom:** iOS Web Push delivery fails with `403 BadJwtToken`.
- **Cause:** Apple's Push Notification service (APNs) requires the `subject` claim in the VAPID signing key (`data/vapid_keys.json` — the cryptographic keypair used to authenticate Web Push messages) to be a real HTTPS origin (like `https://<host>.ts.net`) or real `mailto:` address — never `@localhost` or `.example`.
- **Fix:** `hh-web` automatically records the valid Tailscale HTTPS origin on the first `/api/push/subscribe` request (or set `HOUSEHOLD_VAPID_SUBJECT` explicitly to override it with a `https://...` or `mailto:...` value). Push subscription endpoints are also validated to use `https://` on port `443` and resolve only to public/global IPs (SSRF protection). When migrating to a new host, skip copying `data/vapid_keys.json` so the new host generates a fresh keypair for its URL.

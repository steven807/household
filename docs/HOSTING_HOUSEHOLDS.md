# Hosting Household for Friends & Family

If you want to share Household with non-technical friends or family — without asking them to install GitHub, Python, Docker, or Tailscale — the simplest approach is **hosting an isolated instance per household** behind a reverse proxy.

---

## Architecture: One Process per Household

Because Household scopes all state via `HOUSEHOLD_HOME` (SQLite database, `household_config.json`, `web_auth.json`, VAPID keys, and backups), **run one separate `hh-web` process per household** instead of sharing one database across families.

- **Hard isolation:** Separate SQLite file, cookie signing secret, API tokens, and VAPID keys per family. A query bug can never leak one household's tasks into another.
- **Simple backups & exits:** Backing up, restoring, or handing off a family's data is a single directory copy.
- **Low resource usage:** An idle `hh-web` process uses roughly 40–60 MB of RAM, so a Mac mini or a small \$4–\$10/month VPS easily runs a dozen households.
- **Single code checkout / image:** Upgrade every instance at once by updating the shared code or image and restarting each service.

---

## HTTPS Without Requiring Guests to Install Tailscale

iOS and Android require **HTTPS** for Home Screen PWAs and Web Push notifications. Your guests should not have to install Tailscale on their phones — only your host needs to terminate HTTPS:

- **Recommended — Custom domain + Caddy (or Cloudflare Tunnel):** Route one subdomain per family to its local port. Caddy provisions and renews Let's Encrypt certificates automatically:
  ```caddyfile
  smiths.example.com {
      reverse_proxy 127.0.0.1:8788
  }
  jones.example.com {
      reverse_proxy 127.0.0.1:8789
  }
  ```
- **Avoid subpath routing** (e.g. `host.ts.net/smiths/`): Service Workers, PWA manifests, cookies, and API paths all assume root `/` scope. Subdomains avoid these issues cleanly.

---

## Auth & Security Rules for Hosted Households

For every guest instance:

1. **Require `web_auth.json`** with a unique passphrase (`hh web auth enable`).
2. **Do *not* pass `--trust-tailnet`** — guest instances should always require the family passphrase (or a Bearer API token for external agents).
3. Keep separate `HOUSEHOLD_HOME` directories so HMAC cookie secrets and VAPID keys are never shared across families.
4. Set clear expectations upfront: as the host administrator, you technically have disk access to their SQLite database.

---

## Turning Off Optional Features

The UI automatically hides controls for optional integrations based on `GET /api/config` (`features`), so hosted guests get a clean interface with no dead buttons or confusing setup errors.

Auto-detection checks local binaries/files, and you can **explicitly override any flag** in that household's `data/household_config.json`:

```json
{
  "members": ["Alex", "Jordan"],
  "features": {
    "agent": false,
    "gmail": false,
    "presence": false,
    "push": true
  }
}
```

- **`agent: false`** — hides the header **Agent** button, the **Agent** sync status row, and the **Ask Agent…** email-blocker shortcut. (Guests who want AI chat can still connect their own agent via Bearer token — see [External AI Agents](EXTERNAL_AGENTS.md).)
- **`gmail: false`** — hides the **Email** blocker tab entirely.
- **`presence: false`** — hides **Location / Places** in Preferences and the **Place** dropdowns on projects and tasks.
- **`push: false`** — hides the **Alerts** tab in Preferences and the **Remind me at** field on tasks.

Changes to `"features"` take effect immediately on the next `/api/config` fetch (no restart required).

---

## Provisioning Checklist for a New Household

1. Create a new directory, e.g. `data/households/<slug>/`, and point `HOUSEHOLD_HOME` at it.
2. Create `data/household_config.json` with their member names, timezone, and desired `"features"` overrides.
3. Run `hh web auth enable` (without `--trust-tailnet`) and save the generated passphrase.
4. Start `hh-web` bound to `127.0.0.1:<port>` via systemd, LaunchAgent, or Docker Compose.
5. Add the subdomain route in Caddy (or Cloudflare Tunnel) and verify `https://<slug>.example.com/api/health` returns `{"status":"ok"}`.
6. Include the household's directory in your nightly SQLite hot-backup loop (`backups/<slug>/`).
7. *(Optional)* Run `hh monitor loop` with their `HOUSEHOLD_HOME` if `push` (reminders / Morning Briefing) is enabled.
8. Send them their URL + passphrase (and [Phone Setup Guide](PHONE_SETUP.md) for adding it to their Home Screen).

---

## Hosting Options at a Glance

- **Home Mac mini / Linux box / NAS:** Free, you own the hardware, depends on home power and internet.
- **Small VPS (\$4–\$10/month):** Always-on data-center uptime and clean separation from your home network; managed much like a local Linux host over SSH.
- **Managed app hosts (Railway / Render / Fly.io):** Handle HTTPS, restarts, and persistent volumes through a web dashboard (typically ~\$5–\$10/month per always-on app).

# Connecting External AI Agents

Household's built-in **Agent** (powered by OpenClaw) is optional. If you prefer to drive your household from another AI tool — or host a Household instance for friends and family without running OpenClaw for them — external agents can connect directly to the REST API using **revocable Bearer API tokens** and built-in **agent discovery endpoints**.

---

## Plain Chat vs. Agentic Tools

Plain consumer web chat (such as standard `gemini.google.com` or regular ChatGPT/Claude chat) **cannot make authenticated HTTP requests** to your Household backend on its own. It only generates text.

To read and update tasks, projects, checklists, and blockers, you need a **tool-calling / agentic client** that makes HTTP requests on the model's behalf:

| Client | How it connects | Best for |
|---|---|---|
| **ChatGPT Custom GPT Actions** | Paste `/openapi.json` + Bearer token once in the GPT's Actions settings | Lowest-friction mobile/web experience without running OpenClaw |
| **Agentic apps** (Antigravity, OpenClaw, Claude Code, Cursor, Gemini CLI) | Read `/llms.txt` or `/api/skill` and send authenticated `GET`/`POST`/`PATCH`/`DELETE` calls | Power users and custom workflows |
| **Custom scripts / Gemini API** | Use function calling against `/openapi.json` | Building your own lightweight wrapper or automation |
| **Plain Gemini web chat** | Not supported directly (no built-in arbitrary OpenAPI Actions) | Use the built-in OpenClaw Agent (backed by a Gemini API key) instead |

---

## 1. Create a Revocable Bearer API Token

Never share your household passphrase with an external agent. Instead, create a dedicated API token that can be revoked individually:

```zsh
hh web auth token-add --label "ChatGPT" --member Alice
```

The command prints a token prefixed with `hh_` **once** (only its salted `scrypt` hash is stored in `data/web_auth.json`). Pass it on every API request:

```http
Authorization: Bearer hh_<token>
```

Manage existing tokens anytime:

```zsh
hh web auth token-list
hh web auth token-revoke <token_id>
```

- API tokens **survive passphrase rotation** (`hh web auth rotate`).
- Revoking a token cuts off access immediately without restarting `hh-web` or signing out anyone's phone.
- Check `GET /api/auth/status` with the token header to verify it returns `"via_api_token": true`.

---

## 2. Discovery Endpoints

Every Household server exposes standard discovery endpoints at its base URL:

| Endpoint | Auth | What it returns |
|---|---|---|
| `GET /openapi.json` | Required when auth is enabled | Full FastAPI OpenAPI schema for importing into ChatGPT Custom GPT Actions or tool generators |
| `GET /api/skill` | Required when auth is enabled | Dynamic Markdown guide with live base URL, members/scopes, places, enabled/disabled `features`, key endpoints, and guardrails (add `?format=json` for structured JSON) |
| `GET /llms.txt` | Public stub when unauthenticated; full guide when authenticated | Standard agent discovery file. When web auth is enabled and the caller is unauthenticated, it returns a privacy-safe pointer (no member names or private config) |
| `GET /api/config` | Required when auth is enabled | Members, scopes, places, and resolved `features` booleans (`agent`, `gmail`, `presence`, `push`) |

---

## 3. Feature Awareness & Guardrails

The dynamic guide served by `/api/skill` and `/llms.txt` automatically reflects which optional features are enabled on that instance. External agents should respect the following rules:

- **Skip disabled features:** If `features.gmail`, `features.presence`, `features.push`, or `features.agent` is `false`, do not call those endpoints.
- **No internal IDs in user-visible text:** Refer to tasks, projects, and blockers by human-readable title, never by internal IDs like `p-17` or `t-329`.
- **Verify writes from returned payloads:** After `POST` or `PATCH`, confirm the returned fields (dates, tags, checklist items, place, blockers) actually persisted before reporting success.
- **Strict request validation (`extra="forbid"`):** Create endpoints (`POST /api/projects`, `POST /api/tasks`) reject unknown fields with HTTP `422`. Only send `clear_*` flags (such as `clear_place`, `clear_due_at`) on `PATCH` requests.
- **Safe retries & conflict detection:** Send `client_request_id` on `POST /api/tasks` or `POST /api/tasks/graph` when retrying, and `expected_updated_at` on `PATCH` to avoid overwriting concurrent edits (returns HTTP `409` on conflict).
- **Repeating tasks:** `recurrence` accepts `frequency` (`daily|weekly|monthly|yearly`), `interval`, `mode` (`schedule|after_completion`), `lead_days`, and optional `ends_on` (`YYYY-MM-DD`).
- **Gmail is strictly read-only:** Never attempt to send, delete, trash, or label emails.

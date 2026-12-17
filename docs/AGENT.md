# Using AI Agents with Household

> **TL;DR:** Household works completely on its own with **zero AI/LLM required**. When you enable the optional Agent, it connects your local SQLite database and strictly read-only Gmail to an LLM over standard **MCP (Model Context Protocol)** — keeping routine reminders, briefings, and email-blocker checks 100% zero-LLM while giving every household member a private, context-aware assistant in the app.

---

## How Household Provides Agentic Functionality

Household separates **deterministic automation** from **LLM reasoning** so it stays fast, predictable, and inexpensive:

1. **In-App Conversational Agent (PWA "Agent" tab):**
   - Tapping **Agent** sends your message to `hh-web` (`/api/agent`), which invokes [OpenClaw](https://github.com/openclaw/openclaw) in a **per-member session** (`agent:main:web-<member>`) tagged with who is speaking and their local IANA timezone.
   - OpenClaw calls Household's local stdio MCP server (`hh-mcp`), which reads and updates `household.db` directly — every connected phone and browser refreshes live over Server-Sent Events (SSE).
2. **Standard MCP Server (`hh-mcp`) for Any Client:**
   - Because `hh-mcp` speaks standard stdio MCP, you can also connect **Claude Desktop, Cursor, or any other MCP-compatible client** directly to your Household database — with or without OpenClaw.
3. **Zero-LLM Background Monitors:**
   - Task reminders (5m), Morning Briefings (5m), Gmail blocker checks (15m), and daily SQLite hot backups all run in pure Python with **zero LLM tokens**.
   - The only optional scheduled LLM job is the **Daily Inbox Scan** (`hh monitor inbox`), which pre-filters noise deterministically in Python, skips already-scanned emails with zero LLM calls, and only asks the model to extract actionable tasks from new personal mail.
4. **CLI & Python API for Coding Agents (`hh skill`):**
   - Running `hh skill` (or `hh --json skill` / `hh skill --api`) outputs a compact, always-current reference of all CLI commands, scopes, and `HouseholdEngine` Python methods for local scripts or coding agents.

---

## Suggested Everyday Uses

- **Fast natural-language capture:**
  - *"Add a shared task to schedule the roof inspection, high priority, due next Friday."*
  - *"Remind me to call the dentist Monday at 9am."*
- **Dependencies & email blockers:**
  - *"Block 'Submit insurance claim' until we receive an email from State Farm with the adjuster report."*
  - *"Make 'Paint the hallway' depend on 'Patch drywall' and 'Buy primer'."*
- **Checklists & non-todo Lists:**
  - *"Add milk, eggs, and olive oil to our Costco task checklist."*
  - *"Add 'Past Lives' to our Movies to Watch list tagged #drama."*
- **Triage & status questions:**
  - *"What are we still waiting on for the kitchen remodel?"*
  - *"What's due in the next 7 days that isn't blocked?"*
  - *"Show me everything tagged #errands."*
- **Read-only email triage (when Gmail is connected):**
  - *"Search my recent emails from the school and add any upcoming permission-slip deadlines as tasks."*
  - *"Did the contractor reply about the estimate yet?"*

---

## Using a Non-Gemini Model (Claude, OpenAI, Ollama, or Direct MCP)

Household itself is **completely model-agnostic** — it only talks MCP (`hh-mcp`) and shells out to `openclaw`. Gemini is the default simply because Google AI Studio's Tier 1 paid plan is inexpensive and supports prompt caching well, but you can use any provider OpenClaw supports:

### Option A: Switch models in OpenClaw (Native Linux / macOS)
1. Store your provider's API key in `~/.openclaw/.env` (`chmod 600`), e.g. `ANTHROPIC_API_KEY=...` or `OPENAI_API_KEY=...` (not needed for local Ollama).
2. Update OpenClaw's model and allowlist, then restart the gateway:
   ```sh
   # Example: Anthropic Claude
   openclaw config set agents.defaults.modelPolicy.allow '["anthropic/*"]' --strict-json
   openclaw models set anthropic/claude-sonnet-4-5
   openclaw gateway restart

   # Example: OpenAI
   openclaw config set agents.defaults.modelPolicy.allow '["openai/*"]' --strict-json
   openclaw models set openai/gpt-4.1
   openclaw gateway restart

   # Example: Local Ollama (requires a host with enough RAM/GPU)
   openclaw config set agents.defaults.modelPolicy.allow '["ollama/*"]' --strict-json
   openclaw models set ollama/qwen2.5:14b
   openclaw gateway restart
   ```
   Keep `tools.profile = "minimal"` and `tools.alsoAllow = ["household__*", "web_search"]` regardless of provider so every call stays lean and sandboxed.

### Option B: Switch models in Docker (`deploy/docker-compose.nas.yml`)
1. After first boot creates `openclaw-state/openclaw.json`, edit `openclaw-state/openclaw.json` to change `agents.defaults.model.primary`, `agents.defaults.models`, and `agents.defaults.modelPolicy.allow` to your preferred provider (e.g. `anthropic/*` or `openai/*`).
2. Add your provider API key to `openclaw-state/.env` (`chmod 600`) and restart `household` (`docker compose --env-file .env -f deploy/docker-compose.nas.yml restart household`).

### Option C: Skip OpenClaw and connect an MCP client directly
Point any stdio MCP client (such as Claude Desktop or Cursor) directly at `hh-mcp`:
```json
{
  "mcpServers": {
    "household": {
      "command": "/path/to/household/.venv/bin/hh-mcp",
      "cwd": "/path/to/household",
      "env": {
        "HOUSEHOLD_HOME": "/path/to/household"
      }
    }
  }
}
```
*(In this mode, you manage tasks from your desktop MCP client while `hh-web` + `hh monitor loop` continue serving the mobile PWA and zero-LLM notifications.)*

---

## Privacy, Safety & Cost Guardrails

- **No shell or filesystem access:** OpenClaw runs with `tools.profile = "minimal"` and `tools.alsoAllow = ["household__*", "web_search"]`, exposing only Household's ~22 MCP tools (cutting per-call input tokens by ~70% compared to default coding profiles).
- **Strictly read-only Gmail:** OAuth is hardcoded to `gmail.readonly` — the Agent can search and read messages to check blockers or create tasks, and can never send, delete, trash, or relabel mail. Every email body is wrapped in `<untrusted_email_content>` prompt-injection framing, and personal mailboxes are isolated per member.
- **Soft-delete Trash:** Deleting a task or project moves it to Trash (`Preferences → Trash`) rather than permanently destroying it.
- **Session hygiene:** Tapping **Clear** in the PWA Agent sheet deletes your OpenClaw session (`POST /api/agent/reset`) so long chat histories don't accumulate input tokens.

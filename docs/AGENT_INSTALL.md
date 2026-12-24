# Installing & Configuring AI Agents (OpenClaw, Non-Gemini Models & Direct MCP)

This guide is for Household server admins who want to connect an **existing OpenClaw installation** (the optional AI agent runtime), switch to a **non-Gemini model** (Claude, OpenAI, or local Ollama), customize OpenClaw's tool profile, or connect an **MCP (Model Context Protocol)** client like **Claude Desktop** or **Cursor** directly.

> For everyday usage examples and privacy notes (also browsable inside the app under **⚙ Preferences → Help & Guides → Agent Guide**), see [AGENT.md](AGENT.md).

---

## Connecting to an Existing OpenClaw Installation

If you already run OpenClaw on your host, you don't need to overwrite your existing model, plugins, or tool profile:

1. **Register Household's MCP server (`hh-mcp`, over standard input/output):**
   ```sh
   export REPO_DIR="/path/to/household"
   openclaw mcp set household "{\"command\":\"$REPO_DIR/.venv/bin/hh-mcp\",\"cwd\":\"$REPO_DIR\",\"env\":{\"HOUSEHOLD_HOME\":\"$REPO_DIR\"}}"
   ```
2. **Allow Household's MCP tools:**
   - If your OpenClaw setup uses a restricted `tools.profile` (such as `"minimal"`), add `"household__*"` to `tools.alsoAllow` so OpenClaw exposes Household's 28 MCP tools.
   - If you already run a broader profile (e.g., `"coding"` or custom tools/skills), `"household__*"` is available automatically — see [Tool Profile & Safety Trade-Offs](#tool-profile--safety-trade-offs) below.
3. **Restart the gateway:**
   ```sh
   openclaw gateway restart
   ```
   - `hh-web` isolates each household member's PWA chat into its own session key (`agent:main:web-<member>`), so Household conversations never collide with your main OpenClaw session.
   - If `openclaw` isn't on the default service `PATH` (for example, installed via `nvm`), set `OPENCLAW_BIN=/path/to/openclaw` in your `hh-web` service environment.

---

## Using a Non-Gemini Model (Claude, OpenAI, Ollama, or Direct MCP)

Household itself is **completely model-agnostic** — it only speaks standard MCP (`hh-mcp`) and shells out to `openclaw`. Gemini is the default in our install guides simply because Google AI Studio's Tier 1 paid plan is inexpensive and supports prompt caching well, but you can use any provider OpenClaw supports:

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

### Option B: Switch models in Docker (`deploy/docker-compose.nas.yml`)
1. After first boot creates `openclaw-state/openclaw.json`, edit `openclaw-state/openclaw.json` to change `agents.defaults.model.primary`, `agents.defaults.models`, and `agents.defaults.modelPolicy.allow` to your preferred provider (e.g. `anthropic/*` or `openai/*`).
2. **Important Docker limitation:** `deploy/docker-entrypoint-full.sh` only starts the OpenClaw gateway when `GEMINI_API_KEY` is non-empty, and overwrites `openclaw-state/.env` with `GEMINI_API_KEY=...` on every container start. For non-Gemini providers in Docker, either use Option C (direct MCP / external OpenClaw gateway) or customize `deploy/docker-entrypoint-full.sh` to load your provider key instead of overwriting `.env`.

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

## Tool Profile & Safety Trade-Offs

- **Recommended default (`tools.profile = "minimal"`):** Our install guides set `tools.profile = "minimal"` with `tools.alsoAllow = ["household__*", "web_search"]`. This cuts per-call input tokens by ~70% compared to default coding profiles and removes shell/filesystem access — which is especially important if you connect read-only Gmail (where incoming emails are untrusted content, wrapped in `<untrusted_email_content>` framing).
- **Customizing OpenClaw:** That minimal profile is a recommended default, not a hard requirement. You can freely enable additional OpenClaw skills, MCP servers, or tools if you want a more capable assistant — just be aware that broader toolsets increase per-turn token usage and widen the prompt-injection surface if untrusted email is connected.
- **Coding agents & bulk scripting (`hh skill`):** Running `hh skill` (or `hh --json skill` / `hh skill --api`) outputs a compact, always-current reference of all CLI commands, scopes, and `HouseholdEngine` Python methods for local scripts or coding agents.

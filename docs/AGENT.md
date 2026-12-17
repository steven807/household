# Using the AI Agent in Household

Household works completely on its own with **zero AI required**. When your server has the optional **Agent** enabled, every household member gets a private, context-aware assistant right inside the **Agent** tab that can read and update your tasks, projects, lists, checklists, and blockers directly.

---

## Everyday Things You Can Ask

- **Quick capture in plain English:**
  - *"Add a shared task to schedule the roof inspection, high priority, due next Friday."*
  - *"Remind me to call the dentist Monday at 9am."*
- **Plan a multi-step goal from scratch:**
  - *"We're taking a 10-day trip to Japan in October. Create a shared project with realistic tasks, dependencies like checking passports before booking flights, a packing checklist, and a step-by-step checklist for closing up the house before we leave."*
- **Dependencies & email blockers:**
  - *"Block 'Submit insurance claim' until we receive an email from State Farm with the adjuster report."*
  - *"Make 'Paint the hallway' depend on 'Patch drywall' and 'Buy primer'."*
- **Checklists & Lists:**
  - *"Add paper towels, olive oil, and eggs to our Costco Run checklist."*
  - *"Add 'Past Lives' to our Movies to Watch list tagged #drama."*
- **Status & triage questions:**
  - *"What are we still waiting on for the kitchen remodel?"*
  - *"What's due in the next 7 days that isn't blocked?"*
  - *"Show me everything tagged #errands."*
- **Read-only email triage *(when Gmail is connected)*:**
  - *"Search my recent emails from the school and add any upcoming permission-slip deadlines as tasks."*
  - *"Did the contractor reply about the estimate yet?"*

---

## How It Works Behind the Scenes

- **Live updates:** Every change the Agent makes writes directly to your Household database and appears immediately on all connected phones and browsers.
- **Per-member sessions & ownership:** Each household member has their own private conversation history. New tasks default to whoever is speaking (under **Who**), or `Shared` whenever you ask for a shared task or project.
- **Zero-LLM routine automation:** Task reminders, Morning Briefings, 15-minute Gmail blocker checks, and daily backups all run deterministically in Python with **zero AI calls** — the LLM is only invoked when you actively chat with the Agent (or if your admin enables the optional daily inbox scan).

---

## Privacy, Safety & Tips

- **Strictly read-only Gmail:** When Gmail is connected, access is hardcoded to `gmail.readonly` — the Agent can search and read messages to help with blockers or tasks, and can never send, delete, trash, or relabel email. Personal mailboxes stay isolated per member.
- **Safe undo via Trash:** Deleting a task or project moves it to **⚙ Preferences → Trash** rather than permanently erasing it.
- **Start fresh with `Clear`:** Tap **Clear** in the top-right corner of the **Agent** sheet whenever you move on to a new topic. It clears the chat history without touching your tasks, keeping replies fast and API costs low.
- **Recommended sandbox:** By default, Household's installation guides configure the Agent with a minimal tool profile (only Household's task/Gmail tools and optional web search — no shell or filesystem access), though server admins can customize OpenClaw or swap LLM providers.

> **Server admins:** For installing OpenClaw, connecting an existing OpenClaw setup, switching to Claude/OpenAI/Ollama, or connecting Claude Desktop/Cursor directly via MCP, see the [Agent Installation & Configuration Guide](AGENT_INSTALL.md).

# Using the AI Agent in Household

Household works completely on its own with **zero AI required**. When your server has the optional **Agent** enabled, every household member gets a private, context-aware assistant right inside the **Agent** sheet (the chat icon in the top bar) that can read and update your tasks, projects, lists, checklists, and blockers directly.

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
- **Automatic background alerts (no AI needed):** Task reminders, Morning Briefings, 15-minute email blocker checks, and daily backups all run automatically on your server without using AI — the AI is only used when you actively chat with the Agent (or if your household admin turns on the optional daily inbox scan).

---

## Privacy, Safety & Tips

- **Strictly read-only Gmail:** When Gmail is connected, access is strictly read-only — the Agent can search and read messages to help with blockers or tasks, and can never send, delete, trash, or relabel email. Personal mailboxes stay separate for each member.
- **Safe undo via Trash:** Deleting a task or project moves it to **⚙ Preferences → Tools → Trash** rather than permanently erasing it.
- **Start fresh with `Clear`:** Tap **Clear** in the top-right corner of the **Agent** sheet whenever you move on to a new topic. It clears the chat history without touching your tasks, keeping replies fast and focused.
- **Built-in guardrails:** By default, the Agent is limited to Household's task and read-only email tools (with no access to files or other programs on your computer), though your household admin can customize the setup if desired.

> **Server admins:** For installing the Agent, connecting an existing OpenClaw setup, switching AI providers (Claude, OpenAI, Ollama), or direct MCP setup, see the [Agent Installation & Configuration Guide](AGENT_INSTALL.md).

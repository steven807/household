# Household — Overview

A private, local-first task manager and personal AI assistant built for a 1..N-member household. It runs on your own Mac or Linux host, connects securely to your phones and computers over a private Tailscale network, and combines an uncluttered mobile and web app with a conversational AI agent and read-only email monitoring.

---

## What Makes This Different From a Generic To-Do App?

Many individual features here exist somewhere else—Apple Reminders has shared lists, Todoist has forwarding, and work tools like Asana and Linear have dependencies. What's unusual is combining a small, opinionated set of features built for a household without enterprise bloat:

- **Real Dependency Graphs & Automatic Unblocking:** Tasks can wait on *other tasks* (within or across projects, with cycle protection), future dates, or incoming emails. The main **Next** screen hides everything that's blocked so you only see what you can actually act on right now—while **Browse → Blocked** shows everything that's waiting and why, so nothing disappears into a black hole. Completing a prerequisite or receiving an expected email automatically unlocks downstream tasks and alerts the right phone.
- **Transitive Due-Date & Priority Awareness:** If Task A blocks Task B, which blocks Task C (high priority or due Dec 1), the engine walks the entire chain and flags if A or B has a lower priority, is missing a due date, or is due too late—helpful soft warnings without ever blocking you from saving.
- **Email-as-a-Blocker (Strictly Read-Only, Zero-LLM):** Connected via Google's `gmail.readonly` OAuth scope (physically incapable of sending, trashing, or modifying mail). Instead of just forwarding emails to create tasks, a deterministic background monitor checks pending email blockers every 15 minutes with zero LLM tokens and alerts the right phone when an expected reply lands. You can also ask the Agent to triage your inbox interactively.
- **Local-First Data with Optional AI Agent:** Sensitive household info (finances, insurance, estate planning) stays in a single local SQLite database on your own Linux, macOS, or NAS host, exposed only over your private Tailscale network. The optional **Agent** (OpenClaw talking to that local database and read-only Gmail) knows who is speaking and updates every device live as it works. *(Note: the default Gemini backend runs in Google's cloud under Tier 1 paid API privacy terms; see [AGENT_INSTALL.md](AGENT_INSTALL.md) for local Ollama or other providers.)*
- **Tuned for a Household, Not a Company:** Independent project-vs-task **Who** assignment (`Alice`, `Bob`, or `Shared`) lets a `Shared` project (like *Insurance Claim* or *Home Maintenance*) stay visible to everyone while individual tasks stay assigned to whoever owns the next step—with no workspaces, seats, or Jira-style ceremony.

*Because it's self-hosted and you own the code, you can also adapt or extend it anytime without waiting on a vendor's roadmap.*

---

## Core Capabilities

### 1. Dependency Engine, Priorities & Smart Scheduling
- **Next vs. Blocked:** Every task shows at a glance how many downstream tasks depend on it (`🔓 N`, tappable in Task Details to see and jump to them). The **Blocked** view shows *exactly* what each waiting task is blocked on.
- **Project-linked Priorities & Automatic Urgency:** Tasks support **Low / Medium / High** or **Project (…)** (following the parent project's priority so bumping a project elevates all its tasks at once). Any open task within **24 hours of its deadline** automatically escalates to **High**.
- **In-Place Repeating Tasks:** Supports daily, weekly, monthly, and yearly intervals in two modes—*on schedule* (with optional *"show N days early"* lead time; skips missed periods if done late) or *after completion* (e.g., 3 months after replacing an HVAC filter). Completing a repeating task rolls the **same task** forward in-place (resetting its checklist, stamping *Last done*, and protecting against accidental double-rolls) instead of cluttering your completed history with hundreds of copies.
- **Blocker-Aware Push Reminders, Morning Briefings & Cross-User Alerts:** Optional **Remind me at** alerts, configurable per-member **Morning Briefings** (Due → Newly Visible Today → High Priority → Due Tomorrow, skipping quiet days), and automatic cross-user push alerts when someone assigns a task to you or completes a task that unblocks yours—while automatically skipping blocked tasks so you're never nagged about something you can't do yet.
- **Per-Member Timezones & Soft-Delete Trash:** Each member's IANA timezone is tracked independently (for floating due/defer dates, DST-safe repeating reminders, and local-time Morning Briefings). Deleted tasks and projects move to a restorable **Trash**, and stale-edit conflict detection prevents silently overwriting another device's edits.

### 2. Shared Checklists, `#tags`, Places, Smart Notes & Unified Find
- **Live-Synced Ordered & Unordered Checklists (and Project Promotion):** Any task can hold an **unordered** checklist (groceries: checked items sink to the bottom, re-adding unchecks back to the top, 1-tap *Clear checked*) or **ordered steps** (`1., 2., 3.` procedures: items stay in exact order when checked, with `↑`/`↓` reorder controls). Per-item atomic operations merge concurrent edits across devices cleanly. When a checklist outgrows a single task, 1-tap **Turn into Project…** promotes it into a real project with its items as tasks (preserving order as dependencies if ordered).
- **Lists (Shared & Personal Collections):** Keep non-todo collections—like *To Watch*, *To Read*, or *Restaurants to Try*—in dedicated **Lists** that stay out of **Next**, **Blocked**, and **Morning Briefings**, while retaining `#tags`, Markdown notes, search, and 1-tap completion.
- **Place-Based Presence Filtering (Optional):** Mark projects or tasks as actionable only at specific places (e.g., `Home`), with manual **At \<Place\> / Away** overrides or optional Geofency webhooks (GPS coordinates are discarded immediately). **Next** filters based on *your* current location.

*(All four integrations — **Agent**, **Gmail / Email blockers**, **Presence / Places**, and **Web Push Alerts** — are optional. The app automatically detects what is configured and hides controls for disabled features via `/api/config`, and you can explicitly override them in `data/household_config.json` under `"features"`.)*
- **Lightweight `#tags`, Search & Browse:** Tag tasks across projects (`#errand`, `#tv`, etc.) and combine `#tag` chips, **Who** filters, and full-text search from the top **Search** bar—with **Upcoming**, **Blocked**, **No project**, **Done**, **Lists**, and **Projects** organized under **Browse**.
- **Smart Read-Only Markdown Notes:** Notes and Agent replies render Markdown and automatically turn **dates** into clickable **Google Calendar** day links, **phone numbers** into tap-to-call (`tel:`) links, **emails** into `mailto:` links, and bare URLs into links.

### 3. Private Mobile App (iOS & Android) & Offline Resilience
- **Tailscale-Only HTTPS & Native Web Push:** Built as a Progressive Web App (PWA)—a web app installed directly to each iPhone or Android Home Screen with zero App Store middleman, zero third-party CDNs, and end-to-end encrypted lock-screen push notifications that open straight into the app.
- **Instant Launch & Offline Queueing:** The PWA launches immediately from local cache and detects an unreachable server within ~2 seconds. You can keep browsing, searching, adding tasks, checking off groceries, or queueing questions for the Agent—everything deduplicates and syncs automatically when reconnected.

### 4. Conversational AI Agent
- **Always One Tap Away:** The **Agent** screen maintains a separate conversation session per person (automatically assigning new tasks to the sender unless told `Shared`). You can paste emails or messages verbatim—the Agent understands that *"you"* in pasted text refers to the sender, not the AI.
- **Deep Triage on Desktop:** For bigger workflows (like scanning recent emails to extract projects, tasks, and email blockers), the desktop browser interface shares the exact same database and updates phones live.

---

## Architecture at a Glance

Everything runs locally on a single host (Linux, macOS, or Docker/NAS) with **no cloud hosting, no task-app subscription, and no app-store developer fee**—every infrastructure dependency in the stack is free (the only paid component is the LLM backend used for optional AI chat):

- **Single Local Database & Engine (Python + SQLite):** All projects, tasks, dependencies, checklists, notes, and audit history live in one local SQLite file (`WAL` mode). A shared Python engine powers three interfaces:
  - **Web & Mobile PWA (`FastAPI`):** Serves the self-contained PWA, REST API, live Server-Sent Events (SSE) updates, and native Web Push alerts (iOS APNs & Android FCM using standard VAPID keys—no developer account or app store required).
  - **AI Tool Server (`MCP`):** Exposes the task engine and strictly read-only Gmail queries to the AI agent over local stdio.
  - **Command-Line Tool (`hh`):** Fast terminal interface and entry point for background monitors and Markdown exports.
- **Private Network (`Tailscale` VPN):** The web server binds strictly to `127.0.0.1` and is never exposed to the public internet. **Tailscale** (free personal plan) creates an encrypted peer-to-peer mesh VPN between your host and iOS/Android phones and provides automatic HTTPS (`tailscale serve`), so the app works seamlessly over Wi-Fi or cellular with zero port-forwarding or cloud proxies.
- **Local AI Gateway & Zero-LLM Monitors (`OpenClaw` + Google Gemini, or Built-In Scheduler):** OpenClaw runs as a background service (or in Docker), connecting the app's **Agent** screen to **Google Gemini** (via a Google AI Studio API key with a configurable monthly spend cap) + local MCP tools. Four lightweight background jobs—15-minute read-only Gmail blocker checks, 5-minute task reminders, 5-minute Morning Briefing checks, and daily verified SQLite hot backups (14-day rotation)—all run locally with **zero LLM tokens** (either as OpenClaw command crons or via the built-in `hh monitor loop` scheduler), so AI usage only happens when you actively chat with the Agent (or run the optional daily inbox scan).
- **Always-On Hardware Is Useful, Not Required:** An always-on machine (like a NAS, Raspberry Pi, spare Linux box, or Mac mini) gives you 24/7 live sync and continuous email monitoring—but because the PWA launches instantaneously from local cache and queues edits offline, even a laptop that sleeps when closed works smoothly day-to-day.

---

## Ways to Use Household

- **Multi-Step Projects with Dependencies & Email Blockers:** For multi-step household projects (*Insurance Claim*, *Kitchen Remodel*, *Tax Prep*), chain tasks with `task` dependencies and attach `email` blockers when waiting on a contractor, adjuster, or office. **Next** stays calm—showing only the unblocked step you can take right now—and the background monitor clears email blockers and alerts the right phone when replies land.
- **Personal vs. Shared Separation & Cross-User Handoffs:** Keep personal tasks assigned to yourself while using `Shared` projects to coordinate joint work—assigning a task to your partner or completing a prerequisite automatically notifies them when their step becomes ready.
- **Live-Synced Shared Grocery & Errand Lists (Unordered Checklists):** Keep one `Shared` task (*Groceries* or *Hardware Store*) with an unordered checklist. Either partner can add items throughout the week; at the store, checked items sink to the bottom, concurrent edits merge cleanly across phones, and re-adding an item next week unchecks it back to the top.
- **Recurring Home Maintenance & Reusable Procedures (Repeating Tasks + Ordered Checklists):** Schedule recurring chores (*Replace HVAC filter* every 3 months after completion, *Property tax* yearly with a 14-day lead time) or reusable step-by-step procedures (*Pre-Trip House Checklist* using an ordered `1. 2. 3.` checklist). Completing a repeating task rolls it forward in-place and resets its checklist without cluttering completed history.
- **Shared Media, Books & Restaurant Collections (Lists + `#tags`):** Create a `Shared` **List** for things like *To Watch*, *To Read*, or *Restaurants to Try*. Tag items by category or platform (`#tv`, `#movie`, `#netflix`) and jot down notes—they stay out of **Next** and **Morning Briefings** while remaining searchable and checkable under **Lists**.
- **Conversational Capture & Inbox Triage:** Paste an email, forwarded note, or brain-dump into **Agent** to turn it into structured tasks and blockers, or optionally schedule a daily read-only Gmail scan (`hh monitor inbox`) to catch uncaptured action items.

---

## Built to Grow

- **Extensible by design:** Flexible JSON metadata columns make it easy to prototype new features without rigid schema lock-in, and on-demand **Markdown exports** generate plain-text snapshots of Next Actions and every project for browsing or Obsidian.
- **One-file migration:** Moving from a laptop prototype to a dedicated always-on NAS or Linux/Mac server is essentially a single SQLite database copy.

---

## Design Choices & Intentional Limitations

To keep Household simple, private, and easy to own, it makes several deliberate trade-offs:

- **Household-level trust boundary (no per-user accounts or RBAC):** By default, security lives at the network layer (Tailscale Serve). For devices that cannot install a VPN (such as a managed work phone), Household also supports an optional single shared passphrase (`hh web auth enable --trust-tailnet`) over Tailscale Funnel — still with no per-member accounts, roles, or isolation, so everyone in the household can view and edit all household items.
- **Single-node SQLite (self-hosted, not multi-tenant SaaS):** Everything lives in one local SQLite file designed for a single household, rather than a hosted multi-tenant cloud database.
- **Tailscale + OpenClaw as the recommended stack:** Relies on Tailscale Serve for zero-maintenance HTTPS (required for iOS Web Push) and OpenClaw for the AI agent and cron layer, rather than rebuilding an auth server, push proxy, and agent runtime from scratch.
- **Strictly read-only email integration:** The Gmail client is hardcoded to `gmail.readonly` and intentionally never sends, deletes, or modifies email—keeping the blast radius minimal.
- **Focused task model (not an enterprise PM suite):** Designed around Next Actions, dependency unblocking, lightweight checklists, and Markdown notes—intentionally omitting heavy project-management features like Gantt charts, file storage, or comment threads.

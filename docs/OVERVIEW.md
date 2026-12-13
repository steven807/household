# Household — Overview

A private, local-first task manager and personal AI assistant built for a 1..N-member household. It runs on your own Mac, connects securely to your phones and computers over a private Tailscale network, and combines an uncluttered PWA with a conversational AI agent and read-only email monitoring.

---

## What Makes This Different From a Generic To-Do App?

Most to-do apps (Apple Reminders, Todoist, Things 3) are cloud checklists designed for one person; team tools (Asana, Linear) are way too heavy for a household. This system is built around a few genuinely distinguishing ideas:

- **Real Dependency Graphs & Automatic Unblocking:** Tasks can wait on *other tasks* (within or across projects, with cycle protection), future dates, or incoming emails. The main **Next** screen hides everything that's blocked so you only see what you can actually act on right now—while a dedicated **Blocked** tab makes sure nothing disappears into a black hole. Completing a prerequisite or receiving an expected email automatically unlocks downstream tasks and alerts the right phone.
- **Transitive Due-Date Awareness:** If Task A blocks Task B, which blocks Task C (due Dec 1), the engine walks the entire chain and flags if A or B is missing a due date or due too late—helpful soft warnings without ever blocking you from saving.
- **Strictly Read-Only Email Integration:** Connected via Google's `gmail.readonly` OAuth scope (physically incapable of sending, trashing, or modifying mail). A zero-LLM background monitor checks pending email blockers every 15 minutes and alerts the right phone when an expected reply lands. You can also ask the Agent to triage your inbox into projects and tasks interactively.
- **Multi-Member Household Model (Without Enterprise Bloat):** Projects and tasks have independent scopes (each household member's name, e.g., `Alice`, `Bob`, plus `Shared`). A `Shared` project (like *Insurance Claim* or *Home Maintenance*) gives everyone visibility and shared notes while individual tasks stay assigned to whoever owns the next step—and `Shared` tasks naturally handle both joint work and *"anyone can grab it"* items like a live-synced shared grocery list.
- **Private, Local-First AI:** Sensitive household info (finances, insurance, estate planning) stays in a single local SQLite database on our own Mac, exposed only over our private Tailscale network. The built-in **Agent** (powered by OpenClaw + Google Gemini) talks directly to that database and read-only Gmail, knows who is speaking, and updates both phones live as it works.
- **Home-Built & ~60-Second Iteration:** Because we own every line of code (and pair-program with an AI coding agent), we never wait on a vendor's roadmap or live with annoying quirks—new features and fixes go from idea to running on both iPhones in about a minute.

---

## Core Capabilities

### 1. Dependency Engine, Priorities & Smart Scheduling
- **Next vs. Blocked:** Every task shows at a glance how many downstream tasks depend on it (`🔓 N`, tappable in Task Details to see and jump to them). Blocked tasks live in their own tab showing *exactly* what each one is waiting on.
- **Project-linked Priorities & Automatic Urgency:** Tasks support **Low / Medium / High** or **Project (…)** (following the parent project's priority so bumping a project elevates all its tasks at once). Any open task within **24 hours of its deadline** automatically escalates to **High**.
- **In-Place Repeating Tasks:** Supports daily, weekly, monthly, and yearly intervals in two modes—*on schedule* (with optional *"show N days early"* lead time; skips missed periods if done late) or *after completion* (e.g., 3 months after replacing an HVAC filter). Completing a repeating task rolls the **same task** forward in-place (resetting its checklist, stamping *Last done*, and protecting against accidental double-rolls) instead of cluttering the **Done** tab with hundreds of copies.
- **Blocker-Aware Push Reminders, Morning Briefings & Cross-User Alerts:** Optional **Remind me at** alerts, configurable per-member **Morning Briefings** (Due → Newly Visible Today → High Priority → Due Tomorrow, skipping quiet days), and automatic cross-user push alerts when someone assigns a task to you or completes a task that unblocks yours—while automatically skipping blocked tasks so you're never nagged about something you can't do yet.
- **Per-Member Timezones & Soft-Delete Trash:** Each member's IANA timezone is tracked independently (for floating due/defer dates, DST-safe repeating reminders, and local-time Morning Briefings). Deleted tasks and projects move to a restorable **Trash**, and stale-edit conflict detection prevents silently overwriting another device's edits.

### 2. Shared Checklists, `#tags`, Smart Notes & Unified Filter/Search
- **Live-Synced Ordered & Unordered Checklists:** Any task can hold an **unordered** checklist (groceries: checked items sink to the bottom, re-adding unchecks back to the top, 1-tap *Clear checked*) or **ordered steps** (`1., 2., 3.` procedures: items stay in exact order when checked, with `↑`/`↓` reorder controls). Per-item atomic operations merge concurrent edits across devices cleanly.
- **Lists (Shared & Personal Collections):** Mark any project with status **`List`** (`status="list"`) for collections like *Media to See*, *Books to Read*, *Restaurants to Try*, or *Gift Ideas*. List items stay completely out of **Next**, **Blocked**, and **Morning Briefings**, appear under a dedicated **Lists** tab (auto-shown once you have at least one List), and retain full per-item `#tags`, Markdown notes, search, and 1-tap completion.
- **Lightweight `#tags` & Unified Inline Filter/Search:** Tag tasks across projects (`#distribute`, `#errand`, etc.) and combine Project chips, `#tag` chips, and real-time full-text search right in a single inline bar above the unified grouped task list.
- **Smart Read-Only Markdown Notes:** Notes and Agent replies render Markdown and automatically turn **dates** into clickable **Google Calendar** day links, **phone numbers** into tap-to-call (`tel:`) links, **emails** into `mailto:` links, and bare URLs into links.

### 3. Private iPhone PWA & Offline Resilience
- **Tailscale-Only HTTPS & Native iOS Web Push:** Installed directly to each iPhone's Home Screen with zero App Store middleman, zero third-party CDNs, and end-to-end encrypted lock-screen push notifications that open straight into the app.
- **Instant Launch & Offline Queueing:** The PWA launches immediately from local cache and detects an unreachable server within ~2 seconds. You can keep browsing, searching, adding tasks, checking off groceries, or queueing questions for the Agent—everything deduplicates and syncs automatically when reconnected.

### 4. Conversational AI Agent
- **Always One Tap Away:** The **Agent** screen maintains a separate conversation session per person (automatically filing new tasks under the right scope unless told `Shared`). You can paste emails or messages verbatim—the Agent understands that *"you"* in pasted text refers to the sender, not the AI.
- **Deep Triage on Mac:** For bigger workflows (like scanning recent emails to extract projects, tasks, and email blockers), the Mac browser interface shares the exact same database and updates both phones live.

---

## Architecture at a Glance

Everything runs locally on a single Mac with **no cloud hosting, no task-app subscription, and no Apple Developer fee**—every infrastructure dependency in the stack is free (the only paid component is the LLM backend we already use for AI chat):

- **Single Local Database & Engine (Python + SQLite):** All projects, tasks, dependencies, checklists, notes, and audit history live in one local SQLite file (`WAL` mode). A shared Python engine powers three interfaces:
  - **Web & iPhone App (`FastAPI`):** Serves the self-contained PWA, REST API, live Server-Sent Events (SSE) updates, and native iOS Web Push alerts (using standard VAPID keys—no Apple Developer account or App Store required).
  - **AI Tool Server (`MCP`):** Exposes the task engine and strictly read-only Gmail queries to the AI agent over local stdio.
  - **Command-Line Tool (`hh`):** Fast terminal interface and entry point for background monitors and Markdown exports.
- **Private Network (`Tailscale` VPN):** The web server binds strictly to `127.0.0.1` and is never exposed to the public internet. **Tailscale** (free personal plan) creates an encrypted peer-to-peer mesh VPN between the Mac and both iPhones and provides automatic HTTPS (`tailscale serve`), so the app works seamlessly over Wi-Fi or cellular with zero port-forwarding or cloud proxies.
- **Local AI Gateway & Zero-LLM Cron Jobs (`OpenClaw` + Google Gemini):** OpenClaw runs as a background macOS service, connecting the app's **Agent** screen to **Google Gemini** (via a Google AI Studio API key with a configurable monthly spend cap) + our local MCP tools. It also schedules four lightweight background jobs—15-minute read-only Gmail blocker checks, 5-minute task reminders, 5-minute Morning Briefing checks, and daily verified SQLite hot backups (14-day rotation)—all running locally with **zero LLM tokens**, so AI usage only happens when you actively chat with the Agent.
- **Always-On Hardware Is Useful, Not Required:** An always-on machine (like a Mac mini, Raspberry Pi, or spare Linux box) gives you 24/7 live sync and continuous email monitoring—but because the PWA launches instantaneously from local cache and queues edits offline, even a laptop that sleeps when closed works smoothly day-to-day.

---

## Ways to Use Household

- **Shared Media, Books & Restaurant Lists (`Lists` + `#tags`):** Create a `Shared` **List** (project with status `List`) such as *Media to See*, *Books to Read*, *Restaurants to Try*, or *Gift Ideas*. Tag items by category or platform (`#tv`, `#movie`, `#netflix`, `#apple-tv`, `#continuing`) and jot down who recommended them in Notes. List items stay completely out of **Next** and **Morning Briefings**, live under the **Lists** tab, and remain searchable and checkable when finished.
- **Live-Synced Shared Grocery & Errand Lists (Unordered Checklists):** Keep one `Shared` task (*Groceries* or *Hardware Store*) with an unordered checklist. Either partner can add items throughout the week; at the store, checked items sink to the bottom, concurrent edits merge cleanly across phones, and re-adding an item next week unchecks it back to the top.
- **Multi-Step Projects with Dependencies & Email Blockers:** For multi-step household projects (*Insurance Claim*, *Kitchen Remodel*, *Tax Prep*), chain tasks with `task` dependencies and attach `email` blockers when waiting on a contractor, adjuster, or office. **Next** stays calm—showing only the unblocked step you can take right now—and the background monitor clears email blockers and alerts the right phone when replies land.
- **Recurring Home Maintenance & Reusable Procedures (Repeating Tasks + Ordered Checklists):** Schedule recurring chores (*Replace HVAC filter* every 3 months after completion, *Property tax* yearly with a 14-day lead time) or reusable step-by-step procedures (*Pre-Trip House Checklist* using an ordered `1. 2. 3.` checklist). Completing a repeating task rolls it forward in-place and resets its checklist without cluttering **Done**.
- **Personal vs. Shared Separation + Cross-User Handoffs:** Keep personal tasks in your own scope while using `Shared` projects to coordinate joint work—assigning a task to your partner or completing a prerequisite automatically notifies them when their step becomes ready.
- **Conversational Capture & Daily Inbox Triage:** Paste a messy email, forwarded note, or brain-dump into the **Agent** sheet to turn it into structured tasks and blockers, or enable the optional daily Gmail scan (`hh monitor inbox`) to surface uncaptured actionable emails tagged `#daily-update`.

---

## Built to Grow

- **Extensible by design:** Flexible JSON metadata columns make it easy to prototype new features without rigid schema lock-in, and on-demand **Markdown exports** generate plain-text snapshots of Next Actions and every project for browsing or Obsidian.
- **One-file migration:** Moving from a laptop prototype to a dedicated always-on Mac mini is essentially a single SQLite database copy.

---

## Design Choices & Intentional Limitations

To keep Household simple, private, and easy to own, it makes several deliberate trade-offs:

- **Household-level trust boundary (no per-user auth or isolation):** Security lives at the network layer (Tailscale). There is no login system or per-member access control—everyone in the household can view and edit all scopes.
- **Single-node SQLite (self-hosted, not multi-tenant SaaS):** Everything lives in one local SQLite file designed for a single household, rather than a hosted multi-tenant cloud database.
- **Tailscale + OpenClaw as the recommended stack:** Relies on Tailscale Serve for zero-maintenance HTTPS (required for iOS Web Push) and OpenClaw for the AI agent and cron layer, rather than rebuilding an auth server, push proxy, and agent runtime from scratch.
- **Strictly read-only email integration:** The Gmail client is hardcoded to `gmail.readonly` and intentionally never sends, deletes, or modifies email—keeping the blast radius minimal.
- **Focused task model (not an enterprise PM suite):** Designed around Next Actions, dependency unblocking, lightweight checklists, and Markdown notes—intentionally omitting heavy project-management features like Gantt charts, file storage, or comment threads.

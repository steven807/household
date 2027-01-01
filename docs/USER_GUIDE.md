# Household User Guide

This guide is a complete reference to the Household web and mobile app. If you're opening Household for the first time and want a quick hands-on tour, start with **[Walkthroughs](WALKTHROUGHS.md)** (*Your First 5 Minutes*, *Working Together as a Household*, *Dependencies & Blockers*, *Shared Checklists*, *Projects & Shared Lists*, *Search, Filters & Views*, and *Dates, Schedules & Repeating Tasks*). For optional AI Agent tips, see the **[Agent Guide](AGENT.md)**.

> **Optional features:** Some features described below — **Agent**, **Gmail / Email blockers**, **Location / Places (Presence)**, and **Push Alerts / Reminders** — are optional and may be hidden if your server does not have them configured or explicitly disables them in `data/household_config.json` (`"features"`).

---

## Navigation & Core Views

### Bottom Tabs
- **Next:** Shows only tasks you can act on right now — open tasks in active projects (or no project) whose **Defer until** date has passed and whose blockers are all satisfied. High-priority and due-soon tasks are surfaced at the top. Switch between **By Task** and **By Project** at the top of Next to view tasks flat or grouped under collapsible project headers (with **Collapse all / Expand all** and a `›` shortcut to open any project).
- **Browse:** Your hub for views, lists, and projects:
  - **Quick views:** **Upcoming**, **Blocked**, **No project**, and **Done** tiles at the top with live counts. Tapping any tile opens it as a focused view with a **`‹ Browse`** back header.
  - **Lists:** Holds non-todo collections (*Movies to Watch*, *Books*, *Restaurants*, *Gift Ideas*) pinned above projects so they stay handy without cluttering **Next**, **Blocked**, or your **Morning Briefing**.
  - **Projects:** Shows your projects grouped by status (**Active**, **Blocked**, **On Hold**, **Completed**) with open-task counts. Tap a project card to open its tasks (with the inline quick-add bar at the top); tap the **pencil icon** on a card (or inside the project header) to edit its title, **Who**, priority, type, status, or notes.

### Top Bar & Floating `+` Button
- **Connection dot:** Green when live-synced with your Household server; orange when offline.
- **Search bar:** Type to search across tasks, notes, checklists, projects, and lists, or focus it to filter by **Who**, `#tags`, and **Include done** (works globally or inside any open Browse view or project).
- **Agent icon:** Opens the optional conversational AI assistant with a live status dot (see the [Agent Guide](AGENT.md)).
- **Preferences (`⚙`):** Device member identity, list density, scope filter, push alerts, Morning Briefing, Developer tools, Trash, and built-in Help guides.
- **Floating `+` button:** Bottom-right button to create a new **Task**, **Project**, or **List** from anywhere (defaults to **Task** on Next or inside a project, and **Project** on Browse).

---

## Why Use Projects?

Tasks work completely fine on their own with no project at all — you never have to assign a task to a project. Creating a **Project** is useful whenever you want any of three things:

- **Grouping & shared context:** Keeps related tasks together under one card (with open-task counts, inline quick-add, and project-level **Notes**) and lets you filter down to just that effort.
- **Default Who & inherited priority:** Tasks added inside a `Shared` project automatically default to `Shared` under **Who** (and you can reassign a project and its tasks together). Tasks can also inherit their project's priority (`Project (High/Med/Low)`), so raising or lowering a project automatically shifts its tasks in **Next**.
- **Lifecycle control (`Active`, `On Hold`, `Completed`):** Setting a project to **On Hold** immediately pauses all of its tasks out of **Next** without deleting them — and flags any tasks in *other* projects that are blocked on it (`project on hold`).

---

## Lists

**Lists** are for open-ended collections of things you want to track without turning them into to-do items. Items inside a List never appear in **Next**, **Blocked**, or your **Morning Briefing**, so your actionable views stay focused.

### Creating & Managing Lists
- **Creating a list:** Tap the floating **`+`** button from anywhere and switch the type dropdown to **List**.
- **Adding items:** Open any List from **Browse** and type into the inline quick-add bar at the top (typing `#` autocompletes existing `#tags`). Tap any item to add **Notes** (links, recommendations, addresses) or check it off when watched/visited/bought.
- **Switching between List and Project:** Tap the **pencil icon** on any List or Project card and change **Type** (`List` ↔ `Project`) anytime.

### Popular Shared Household Lists
Setting **Who** to `Shared` makes a List visible and editable by everyone in the household:
- **Movies & Shows to Watch** — tag by genre (`#comedy`, `#scifi`, `#doc`) and drop streaming notes or trailers in **Notes**.
- **Restaurants to Try** — keep neighborhood tags (`#downtown`, `#date-night`) and auto-clickable addresses/phone numbers in **Notes**.
- **Gift Ideas** — collect ideas year-round for birthdays and holidays without cluttering your weekly tasks.
- **Books / Podcasts / Travel Ideas** — save recommendations as they come up so you can filter by `#tag` later.

### When to Use a List vs. a Task with a Checklist
- Use a **List** when each entry is its own distinct thing that might need its own `#tags`, **Notes**, or links (e.g., *Movies to Watch*, *Restaurants to Try*, *Gift Ideas*).
- Use a **Task with a Checklist** when you have a single task or procedure with smaller checkable sub-items inside it — either items you can check off in any order (**• Items**, with **Clear checked**) or numbered steps to follow in sequence (**1. Steps**).

---

## Working with Tasks

- **Completing & Undoing:** Tap the circular **checkmark** on the right side of any task to mark it done (it turns green). An **Undo** toast appears briefly if you tapped by mistake, or you can open **Browse → Done** and tap a green checkmark to reopen it anytime.
- **Inline Quick-Add:** Inside any open project or list, type directly into the quick-add row at the top to add items rapidly. Type `#` to autocomplete existing `#tags` right inside the title.
- **Who (Household Members + `Shared`):** Every task, project, and list is assigned to a specific household member or to `Shared` via the **Who** field. New tasks default to you — or `Shared` when added inside a `Shared` project. You can reassign a project and its tasks together from the project edit sheet.

---

## Search, Filters & Views

### Search & Filters (Top Bar)
Tap the **Search** bar in the top bar to narrow tasks globally or within any open Browse view or project:

- **Free-text & `#tags`:** Type text to search titles, notes, and checklist items (plain-text search also surfaces matching Projects and Lists). Tap a `#tag` suggestion — or any `#tag` pill on a task card — to add it as a filter chip; you can stack multiple `#tags` together.
- **Who & Include done:** Filter by a specific household member (or `Shared`), or toggle **Include done** to include completed tasks in your search results. Tap **×** to clear search and filters (when inside a Browse view or project, clearing search keeps you in that view).

### Browse Views
Open **Browse** in the bottom bar for dedicated views:

- **Upcoming:** Groups scheduled tasks chronologically by due date. Items due more than 7 days out are tucked into a collapsible **Later** section so your immediate week stays focused.
- **Blocked:** Shows tasks waiting on another task, an incoming email, or a future date/deferral — sorted by **task** blockers first, then **email/external**, then **date/defer** (earliest → latest by unlock date). Includes visual flags if a prerequisite task or its project is on hold or deleted, and tapping a task blocker jumps straight to that prerequisite.
- **No project:** Shows standalone open tasks that aren't assigned to any project.
- **Done:** Shows completed tasks so you can review or reopen them.

---

## Task Details Sheet

Tap any task card to open its detail sheet. The top section holds **Title**, **Priority** (**Low**, **Medium**, **High**, or **Project** to inherit the parent project's priority), **Who**, **Defer until** (with a 1-tap **Tomorrow** link and an **Also due then** checkbox), **Project / List**, and **Tags**. If other tasks depend on this one, a **Needed by** badge appears next to the title so you can inspect downstream tasks with one tap.

Below the quick properties are four tabs:

### 1. Notes
- Supports simple text formatting (`**bold**`, bullet lists, and clickable links).
- The **first line of Notes** automatically previews right under the title on task and project cards (in **Detailed** list density), so you can put a quick summary on line 1 and longer details below.
- Automatically turns web links, email addresses, phone numbers, and dates into tappable links (tapping a date opens Google Calendar).
- Tap anywhere on the rendered preview (or tap **Edit**) to switch into the editor.

### 2. Checklist
- Switch each checklist between two modes:
  - **• Items** *(any order)*: For items that don't need a fixed sequence — checked items sink to the bottom out of your way, and **Clear checked** cleans them up in one tap.
  - **1. Steps** *(in sequence)*: For step-by-step procedures — items stay numbered in order as you check them off, with **↑ / ↓** buttons to reorder.
- Add multiple items at once by separating them with commas (e.g., `paper towels, olive oil, eggs`), and tap any item to rename it inline.
- Each checkmark is saved individually, so two people checking off items at the same time won't overwrite each other.
- **Turn into Project:** When a checklist has unchecked items, tap **Turn into Project…** at the bottom of the **Checklist** tab to atomically promote the task into a new Project (inheriting its priority, place, scope, and notes; skipping already-checked items; moving the original task to **Trash**). **• Items** items become parallel tasks; **1. Steps** become sequential tasks chained with blockers (only step 1 starts in **Next**).

### 3. Blockers
Tasks can wait on three kinds of blockers, and automatically reappear in **Next** once every blocker is cleared:
- **Task:** Search for a prerequisite task. Household prevents circular dependencies and lets you clear a blocker anytime with **×** if plans change *(if a prerequisite task or its project is put on hold or deleted, a **Waive** button also appears right on the task card)*. Tap any saved task blocker to jump straight up the chain to that prerequisite task.
- **Date:** Hide/block the task until a specific calendar date (includes a 1-tap **Tomorrow** link).
- **Email *(optional, requires Gmail)*:** Wait for an incoming email. You can enter a description and an optional Gmail search query (e.g., `from:adjuster@firm.com`), tap **Test** to verify the query against your read-only Gmail connection, or — if the Agent is also enabled — tap **Ask Agent to set up email blocker…** to have the AI assistant craft the query for you. Hidden when Gmail is not configured or disabled.

### 4. Schedule
- **Due by:** Set a real deadline (with a **Same as defer** link when a **Defer until** date is set).
- **Remind me at:** Schedule a push notification to your phone at a specific date and time *(warns you if push alerts aren't enabled on this device)*.
- **Repeat:** Set **Daily / every N days**, **Weekly / every N weeks**, **Monthly / every N months**, or **Yearly / every N years** recurrence (see [Dates, Schedules & Repeating Tasks](#dates-schedules--repeating-tasks) below for how **On schedule**, **After completion**, and **Show early** work).
- **Undo last completion:** Roll back a repeating task if you accidentally checked it off.

---

## Dates, Schedules & Repeating Tasks

Household gives you a few distinct ways to work with time so your **Next** list stays calm and focused on what matters today:

### `Defer until` vs. `Due by` vs. `Remind me at`
- **`Defer until` (start date / snooze, top grid):** Use this when you *can't* or *don't want to* act on a task yet — for example, tap **Tomorrow** to clear it off today's list without creating a fake deadline. The task stays out of **Next** until that morning, when it reappears automatically.
- **`Due by` (deadline, Schedule tab):** Use this for a real deadline (like *"Pay property tax"* or *"Return library books"*). Tasks with a **Due by** date also show up in **Browse → Upcoming**, grouped by date (with anything more than 7 days away tucked into **Later**).
- **`Remind me at` (exact nudge, Schedule tab):** Use this when you want a push alert on your phone at a specific date and time (like *"Call the dentist"* Monday at 9:00 AM).
- **Tip — you can combine them:** A task due on Friday can have **Defer until** set to Wednesday so you don't stare at it on Monday, and still get plenty of time to finish it before Friday. Or check **Also due then** under **Defer until** when a task is both deferred and due the same day.

### Automatic Priority Boost for Due-Soon Tasks
You don't need to mark every task **High** priority just because it has a deadline. Any open task that is **overdue, due today, or due tomorrow** is automatically boosted to **High** priority at the top of **Next** so it never slips through the cracks.

If a task is blocking another task that has an *earlier* due date or a *higher* priority, Household also shows a gentle warning inside the task sheet so you can adjust before the bottleneck catches up with you.

### Repeating Tasks
Repeating tasks roll forward **in place** — when you check one off, Household updates that same task to its next cycle (resetting any checklist items inside it and stamping *Last done*) instead of filling your completed history with dozens of copies.

- **On schedule:** Keeps the task anchored to the calendar — ideal for fixed dates like *Pay HOA dues* on the 1st of every month or *Take out recycling* every Thursday. If you check it off a few days late, the next due date still lands on the regular schedule (skipping past missed periods).
- **After completion:** Schedules the next due date relative to *the day you actually finished it* — ideal for maintenance chores like *Replace furnace filter* every 3 months or *Rotate tires* every 6 months. If you do it two weeks late, the next cycle shifts two weeks later too.
- **Show early (`N` days before due):** Automatically sets **Defer until** to *N* days before the next due date when the task rolls forward. For example, a monthly bill with **Show early = 5 days** stays hidden for most of the month and reappears in **Next** 5 days before it's due.
- **Undo last completion:** If you checked off a repeating task by mistake and rolled it to the next cycle, open its **Schedule** tab and tap **Undo last completion** to put it right back.

### Morning Briefing vs. 24-Hour Alerts
- When **Morning Briefing** is **off** (under **⚙ Preferences**), Household sends an individual push alert about 24 hours before a task's **Due by** date.
- When **Morning Briefing** is **on**, Household bundles everything relevant — tasks due today, tasks that just passed **Defer until**, high-priority items, and tasks due tomorrow — into one daily summary at your chosen local time (and skips quiet days).

---

## Preferences (`⚙`)

Preferences is organized into **4 tabs** (**General**, **Alerts**, **Tools**, **Help**) with a sticky **Done** button in the header:

### General
- **Using This Device:** Sets your active member identity (remembered on this device) for default **Who** assignment, push alerts, Morning Briefing, and Agent sessions.
- **Location / Places:**
  - Projects and tasks can be marked as only actionable at specific places (e.g., `Home`):
    - **Projects:** Set a **Default Place** (e.g., `Home only` or `Anywhere`).
    - **Tasks:** Inherit the parent project's place automatically (`Project (Home)`), or override to **Anywhere (override)** or a specific place.
    - **Filtering on Next:** Filters based on *your* current presence (not another member's). If your location is unknown, all tasks stay visible; when tasks are hidden, a compact banner at the top shows the count with a 1-tap **Show all** / **Hide** toggle.
    - **Manual override:** Tap **At \<Place\>** (e.g., **At Home**) / **Away** when online (never queued offline, and skipped if a newer Geofency webhook arrived).
- **Display:**
  - **Scope (`All` / `Personal`):** Choose **All** *(default)* to see your personal items and `Shared` items together, or **Personal** to hide `Shared` tasks, projects, and lists everywhere (including inside opened projects). Saved per device. When shared items are hidden, a banner shows the count with a 1-tap **Show shared** button.
  - **Density (`Detailed` / `Compact`):**
    - **Detailed** *(default)* shows the first line of **Notes**, project/due/blocker details, and full-size cards.
    - **Compact** hides the Notes preview line and extra badges, moves checklist progress and project counts inline next to titles, and shrinks spacing so you can scan long lists at a glance.
  - **Appearance (`Auto` / `Light` / `Dark`):** Choose Light or Dark mode for this device, or leave it on **Auto** to follow your phone or computer's day/night setting.
  - **Theme (`Linen` / `Sage` / `Plum` / `Classic`):** Pick your preferred color palette on this device (every theme has both a Light and a Dark version).

### Alerts
- **Push Alerts (This Device):** Tap **Enable Alerts** to turn on push notifications for this phone or browser. Once enabled, tap **Alerts On · Test** anytime to send a test alert, or tap **Disable** to turn alerts off on this device.
- **Past Alerts:** Opens a full-screen, scrollable history of all past push notifications and Morning Briefings — useful because iOS and Android banners often truncate longer alerts.
- **Morning Briefing:** Toggle **Daily summary push** on and pick your preferred local time. On days with relevant tasks, Household sends one summary push (Due today, newly visible, high-priority, and due tomorrow) and replaces individual 24-hour due-soon alerts. Quiet days send nothing.

### Tools
- **App & Utilities:**
  - **Trash:** Deleting a task, project, or list moves it to **Trash** rather than erasing it immediately. From here you can **Restore** individual items, delete them permanently, or **Empty Trash**.
  - **QR Code & Link:** Displays a scannable QR code (and 1-tap **Copy Link**) for your Household server URL so another household member can point their phone camera at your screen instead of typing the address.
  - **Developer:**
    - **Show IDs:** Displays subtle item numbers (like `t-12` or `p-3`) on cards — mainly useful if you also manage tasks from a computer terminal.
    - **Events:** Filterable history (**All**, **Automations**, **Blockers**, **Tasks**) showing what changed and who — or which automatic check — changed it.
  - **Reload App:** Forces the app to reload fresh from your Household server.
- **System Status:** Displays connection state, queued offline changes, Agent status, **Auth mode** (`Tailscale VPN`, `Session cookie`, or `Off`), local timezone, and last sync time.
- **Sign Out:** Appears cleanly below the status line (with a confirmation prompt) only when web auth is enabled and the device is not connected over a trusted Tailscale VPN peer.

### Help
- **Guides & Documentation:** Opens the built-in **Walkthroughs**, **User Guide**, **Power User**, and **Agent Guide** right inside the app.

---

## Offline Support & Live Sync

- **Real-time updates:** Changes made by any household member or the Agent appear automatically on every open phone and browser without needing to refresh. You can also **pull down to refresh** at the top of any list.
- **Offline queueing:** If your server is temporarily unreachable, an orange banner appears at the top. You can keep checking off tasks, adding items, and typing Agent messages — edits and Agent questions are saved on your device and sent automatically once reconnected (with **Retry** / **Clear** controls if needed).
- **Conflict protection:** If two people edit the same task at the exact same moment, Household warns you before overwriting newer changes.
- **Android Back gesture:** Swiping Back on Android dismisses open popups, detail sheets, and the Agent sheet cleanly instead of exiting the app.

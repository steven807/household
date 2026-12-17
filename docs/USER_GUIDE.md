# Household User Guide

Welcome to **Household**. If you've just opened the app for the first time, the short walkthrough below will take you through the everyday flow in a couple of minutes. After that, the reference sections cover every view, tab, and preference in detail.

---

## Your First 5 Minutes (Walkthrough)

1. **Tell the app who you are**
   - Tap **⚙** in the top-right corner to open **Preferences** and select your name. Household remembers you on this device so new tasks default to you, and push alerts know who to notify.
   - *(Optional)* While you're there, tap **Enable Alerts** if you'd like push notifications on this device.

2. **Create your first project**
   - Tap **+ Add** in the top bar.
   - At the top of the sheet, switch the type dropdown from **Task** to **Project**.
   - Give it a name (for example, *Weekend Yard Work*), choose **Who** (just you, or `Shared` for the whole household), and tap **Save**.

3. **Add a couple of tasks — two ways**
   - **Full form (great when you want a due date or notes):** Tap **+ Add** (leaving it on **Task**), enter a title like *Buy mulch*, choose *Weekend Yard Work* under **Project**, pick a **Due by** date or add a tag like `#errands`, and tap **Save**.
   - **Inline quick-add (great for rapid capture):** Tap **Projects** in the bottom bar, tap your *Weekend Yard Work* card to open it, and type directly into the quick-add box at the top — for example, `Spread mulch around front beds #yard`. Typing `#` pops up existing tags so you can reuse them with a tap. Hit **Add**.

4. **Link a blocker (or add a checklist)**
   - Tap *Spread mulch around front beds* to open its **Task Details** sheet.
   - Tap the **Blockers** tab, leave it on **Task**, search for *Buy mulch*, and tap **+ Add**, then **Save**.
   - Switch to the **Next** tab at the bottom: you'll see *Buy mulch* ready to go, while *Spread mulch* stays out of your way until you actually have the mulch.

5. **Search and filter**
   - Tap **Filter** in the top bar.
   - Type `mulch` to find both tasks, or tap a `#tag` chip to narrow by tag.
   - Tap **Blocked** under **Views** to see *Spread mulch* waiting on *Buy mulch*, or **Upcoming** to see tasks grouped by due date. Tap **×** to clear the filter when you're done.

6. **Finish a task (and watch it unblock the next one)**
   - Back on **Next**, tap the circular **checkmark** on the right side of *Buy mulch*.
   - It turns green and slides off your **Next** list — a brief **Undo** banner appears at the bottom in case you tapped by mistake.
   - Immediately, *Spread mulch around front beds* unblocks and appears in **Next**.
   - Want to reopen something you finished earlier? Tap **Filter → Done** and tap its green checkmark.

7. **Try the Agent *(optional)***
   - If your server has the AI Agent enabled, tap **Agent** in the top bar and try a plain-English request like *"Add milk, eggs, and olive oil to a shared Costco task"* or *"What's due this week?"*. See [AGENT.md](AGENT.md) for more ideas.

---

## Why Use Projects (and Lists)?

Tasks work completely fine on their own with no project at all — you never have to assign a task to a project. Creating a **Project** is useful whenever you want any of four things:

- **Grouping & shared context:** Keeps related tasks together under one card (with open-task counts, inline quick-add, and project-level **Notes**) and lets you filter down to just that effort.
- **Default Who & inherited priority:** Tasks added inside a `Shared` project automatically default to `Shared` under **Who** (and you can reassign a project and its tasks together). Tasks can also inherit their project's priority (`Project (High/Med/Low)`), so raising or lowering a project automatically shifts its tasks in **Next**.
- **Lifecycle control (`Active`, `On Hold`, `Completed`, `Archived`):** Setting a project to **On Hold** immediately pauses all of its tasks out of **Next** without deleting them — and flags any tasks in *other* projects that are blocked on it (`project on hold`).
- **Non-todo Lists:** Choose **+ Add → List** for open-ended collections (*Movies to Watch*, *Restaurants*, *Gift Ideas*) so they live in the **Lists** tab and stay out of **Next**, **Blocked**, and **Morning Briefings**. You can switch any Project or List between types anytime via **Type** on its edit sheet.

---

## Navigation & Core Views

### Bottom Tabs
- **Next:** Shows only tasks you can act on right now — open tasks in active projects (or no project) whose **Hide until** date has passed and whose blockers are all satisfied. High-priority and due-soon tasks are surfaced at the top.
- **Projects:** Shows your projects with open-task counts. Tap a project card to open its tasks (with the inline quick-add bar at the top); tap the **pencil icon** on a card to edit the project's title, **Who**, priority, status, or notes.
- **Lists:** Appears automatically once you create a **List** (**+ Add → List**). Lists hold non-todo collections — *Movies to Watch*, *Books*, *Restaurants*, *Gift Ideas* — so they stay organized without cluttering **Next**, **Blocked**, or your **Morning Briefing**.

### Top Bar
- **Connection dot:** Green when live-synced with your Household server; orange when offline.
- **Filter:** Opens the unified search, chip-filter, and view bar.
- **Agent:** Opens the optional conversational AI assistant.
- **+ Add:** Creates a new **Task**, **Project**, or **List** from anywhere.
- **⚙ Preferences:** Device member identity, list density, push alerts, Morning Briefing, Developer tools, and Trash.

---

## Working with Tasks

- **Completing & Undoing:** Tap the circular **checkmark** on the right side of any task to mark it done (it turns green). An **Undo** toast appears briefly if you tapped by mistake, or you can open **Filter → Done** and tap a green checkmark to reopen it anytime.
- **Inline Quick-Add:** Inside any open project or list, type directly into the quick-add row at the top to add items rapidly. Type `#` to autocomplete existing `#tags` right inside the title.
- **Who (`1..N` Members + `Shared`):** Every task and project is assigned to a specific household member or to `Shared` via the **Who** field. New tasks default to you — or `Shared` when added inside a `Shared` project. You can reassign a project and its tasks together from the project edit sheet.

---

## Unified Filter Bar & Views

Tap **Filter** in the top bar to combine any of the following at once:

- **Search & Chips:** Type text to search titles, summaries, notes, and checklist items. Tap a `#tag` suggestion (or any `#tag` pill on a task card) to add it as a filter chip — you can stack multiple `#tags` and a **Project** chip together.
- **Views:**
  - **Upcoming:** Groups scheduled tasks chronologically by due date. Items due more than 7 days out are tucked into a collapsible **Later** section so your immediate week stays focused.
  - **Blocked:** Shows tasks waiting on another task, a future date, or an incoming email — including visual flags if a prerequisite task's project is on hold, cancelled, or deleted.
  - **Done:** Shows completed tasks (or includes completed tasks alongside your current filter) so you can review or reopen them.

---

## Task Details Sheet

Tap any task card to open its detail sheet. The top section holds **Title**, **Summary**, **Priority** (**Low**, **Medium**, **High**, or **Project** to inherit the parent project's priority), **Who**, **Due by**, **Project / List**, and **Tags**. If other tasks depend on this one, a **Needed by** badge appears next to the title so you can inspect downstream tasks with one tap.

Below the quick properties are four tabs:

### 1. Notes
- Supports Markdown (`**bold**`, bullet lists, links).
- Automatically turns URLs, email addresses, phone numbers, and dates into tappable links (tapping a date opens Google Calendar).
- Tap anywhere on the rendered preview (or tap **Edit**) to switch into the editor.

### 2. Checklist
- Switch each checklist between two modes:
  - **• List** *(unordered — great for groceries or packing)*: Checked items sink to the bottom, and a **Clear checked** button cleans them up in one tap.
  - **1. Steps** *(ordered — great for procedures)*: Items stay numbered in sequence when checked, with **↑ / ↓** buttons to reorder.
- Add multiple items at once by separating them with commas (e.g., `milk, eggs, olive oil`), and tap any item to rename it inline.
- Checklist edits are applied atomically per item, so two people checking off groceries at the same time won't overwrite each other.

### 3. Blockers
Tasks can wait on three kinds of blockers, and automatically reappear in **Next** once every blocker is cleared:
- **Task:** Search for a prerequisite task. Household prevents circular dependencies and lets you **Waive** a blocker in one tap if plans change.
- **Date:** Hide/block the task until a specific calendar date.
- **Email:** Wait for an incoming email. You can enter a description and an optional Gmail search query (e.g., `from:adjuster@firm.com`), tap **Test** to verify the query against your read-only Gmail connection, or tap **Ask Agent to set up email blocker…** to have the AI assistant craft the query for you.

### 4. Schedule
- **Hide until:** Defer a task until a future date so it stays out of **Next** until you're ready.
- **Remind me at:** Schedule a timezone-aware push notification at a specific date and time.
- **Repeat:** Set **Daily**, **Weekly**, **Monthly**, or **Yearly** recurrence, with custom intervals (**Every N**), **On schedule** vs. **After completion** rolling, and **Show early** (reveal the next occurrence *N* days before it's due).
- **Undo last completion:** If you accidentally checked off a recurring task and rolled it to the next cycle, open **Schedule** and tap **Undo last completion** to roll it back.

---

## Preferences (`⚙`)

- **Who is using this device?** Sets your active member identity (remembered on this device) for default **Who** assignment, push alerts, Morning Briefing, and Agent sessions.
- **List density (`Detailed` / `Compact`):**
  - **Detailed** *(default)* shows task summaries, project/due/blocker metadata pills, and full-size cards.
  - **Compact** hides summaries and extra badges, moves checklist progress and project counts inline next to titles, and shrinks spacing so you can scan long lists at a glance.
- **Push Alerts (this device):** Tap **Enable Alerts** to subscribe this phone or browser to Web Push notifications (once enabled, tap again anytime to send a test alert).
- **Past Alerts:** Opens a full-screen, scrollable history of all past push notifications and Morning Briefings — useful because iOS and Android banners often truncate longer alerts.
- **Morning Briefing:** Toggle **Daily push** on and pick your preferred local time. On days with relevant tasks, Household sends one summary push (Due today, newly visible, high-priority, and due tomorrow) and replaces individual 24-hour due-soon alerts. Quiet days send nothing.
- **Developer:**
  - **Show IDs:** Displays subtle `t-N`, `p-N`, and `d-N` IDs on cards (handy if you also use the `hh` CLI).
  - **Events:** Filterable audit log (**All**, **Automations**, **Blockers**, **Tasks**) showing what changed and who — or which monitor — changed it.
- **Trash:** Deleting a task or project moves it to soft-delete **Trash** rather than erasing it immediately. From here you can **Restore** individual items, delete them permanently, or **Empty Trash**.
- **Reload App:** Forces a fresh reload of the PWA shell and cached data.

---

## Offline Support & Live Sync

- **Real-time sync:** Changes made by any household member, the Agent, or the CLI push to open browsers and phones automatically over Server-Sent Events (SSE). You can also **pull down to refresh** at the top of any list.
- **Offline queueing:** If your server is temporarily unreachable, an orange banner appears at the top. You can keep checking off tasks, adding items, and typing Agent messages — edits and Agent questions queue separately on your device and sync automatically when reconnected (with **Retry** / **Clear** controls if needed).
- **Conflict protection:** If two people edit the same task simultaneously, Household detects the stale edit and prompts before overwriting newer changes.
- **Android Back gesture:** Swiping Back on Android dismisses open modals, detail sheets, and the Agent sheet cleanly instead of exiting the app.

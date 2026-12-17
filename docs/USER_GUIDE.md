# Household User Guide

This guide is a complete reference to the Household web and mobile app. If you're opening Household for the first time and want a quick hands-on tour, start with **[Walkthroughs](WALKTHROUGHS.md)** (*Your First 5 Minutes*, *Working Together as a Household*, *Dependencies & Blockers*, *Shared Checklists*, *Projects & Shared Lists*, *Search, Filters & Views*, and *Using the AI Agent*).

---

## Navigation & Core Views

### Bottom Tabs
- **Next:** Shows only tasks you can act on right now — open tasks in active projects (or no project) whose **Hide until** date has passed and whose blockers are all satisfied. High-priority and due-soon tasks are surfaced at the top.
- **Projects:** Shows your projects with open-task counts. Tap a project card to open its tasks (with the inline quick-add bar at the top); tap the **pencil icon** on a card to edit the project's title, **Who**, priority, type, status, or notes.
- **Lists:** Holds non-todo collections (*Movies to Watch*, *Books*, *Restaurants*, *Gift Ideas*) so they stay organized without cluttering **Next**, **Blocked**, or your **Morning Briefing**. Tap **+ Add** from the **Lists** tab to create a new list right away.

### Top Bar
- **Connection dot:** Green when live-synced with your Household server; orange when offline.
- **Find:** Opens the search bar, `#tag` filter chips, and **Upcoming / Blocked / Done** views.
- **Agent:** Opens the optional conversational AI assistant (see the [Agent Guide](AGENT.md)).
- **+ Add:** Creates a new **Task**, **Project**, or **List** from anywhere.
- **⚙ Preferences:** Device member identity, list density, push alerts, Morning Briefing, Developer tools, and Trash.

---

## Why Use Projects?

Tasks work completely fine on their own with no project at all — you never have to assign a task to a project. Creating a **Project** is useful whenever you want any of three things:

- **Grouping & shared context:** Keeps related tasks together under one card (with open-task counts, inline quick-add, and project-level **Notes**) and lets you filter down to just that effort.
- **Default Who & inherited priority:** Tasks added inside a `Shared` project automatically default to `Shared` under **Who** (and you can reassign a project and its tasks together). Tasks can also inherit their project's priority (`Project (High/Med/Low)`), so raising or lowering a project automatically shifts its tasks in **Next**.
- **Lifecycle control (`Active`, `On Hold`, `Completed`, `Archived`):** Setting a project to **On Hold** immediately pauses all of its tasks out of **Next** without deleting them — and flags any tasks in *other* projects that are blocked on it (`project on hold`).

---

## Lists

**Lists** are for open-ended collections of things you want to track without turning them into to-do items. Items inside a List never appear in **Next**, **Blocked**, or your **Morning Briefing**, so your actionable views stay focused.

### Creating & Managing Lists
- **From the Lists tab:** Open **Lists** in the bottom bar and tap **+ Add** (it automatically defaults to **Add List**).
- **From anywhere:** Tap **+ Add** in the top bar and switch the dropdown from **Task** to **List**.
- **Adding items:** Open any List and type into the inline quick-add bar at the top (typing `#` autocompletes existing `#tags`). Tap any item to add **Notes** (links, recommendations, addresses) or check it off when watched/visited/bought.
- **Switching between List and Project:** Tap the **pencil icon** on any List or Project card and change **Type** (`List` ↔ `Project`) anytime.

### Popular Shared Household Lists
Setting **Who** to `Shared` makes a List visible and editable by everyone in the household:
- **Movies & Shows to Watch** — tag by genre (`#comedy`, `#scifi`, `#doc`) and drop streaming notes or trailers in **Notes**.
- **Restaurants to Try** — keep neighborhood tags (`#downtown`, `#date-night`) and auto-clickable addresses/phone numbers in **Notes**.
- **Gift Ideas** — collect ideas year-round for birthdays and holidays without cluttering your weekly tasks.
- **Books / Podcasts / Travel Ideas** — save recommendations as they come up so you can filter by `#tag` later.

### When to Use a List vs. a Task with a Checklist
- Use a **List** when each entry is its own distinct thing that might need its own `#tags`, **Notes**, or links (e.g., *Movies to Watch*, *Restaurants to Try*, *Gift Ideas*).
- Use a **Task with a Checklist** when you have a single task or procedure with smaller checkable sub-items inside it — either items you can check off in any order (**• List**, with **Clear checked**) or numbered steps to follow in sequence (**1. Steps**).

---

## Working with Tasks

- **Completing & Undoing:** Tap the circular **checkmark** on the right side of any task to mark it done (it turns green). An **Undo** toast appears briefly if you tapped by mistake, or you can open **Find → Done** and tap a green checkmark to reopen it anytime.
- **Inline Quick-Add:** Inside any open project or list, type directly into the quick-add row at the top to add items rapidly. Type `#` to autocomplete existing `#tags` right inside the title.
- **Who (Household Members + `Shared`):** Every task, project, and list is assigned to a specific household member or to `Shared` via the **Who** field. New tasks default to you — or `Shared` when added inside a `Shared` project. You can reassign a project and its tasks together from the project edit sheet.

---

## Find, Search & Views

Tap **Find** in the top bar to combine any of the following at once:

- **Search & Chips:** Type text to search titles, notes, and checklist items. Tap a `#tag` suggestion (or any `#tag` pill on a task card) to add it as a filter chip — you can stack multiple `#tags` and a **Project / List** chip together.
- **Views:**
  - **Upcoming:** Groups scheduled tasks chronologically by due date. Items due more than 7 days out are tucked into a collapsible **Later** section so your immediate week stays focused.
  - **Blocked:** Shows tasks waiting on another task, a future date, or an incoming email — including visual flags if a prerequisite task's project is on hold, cancelled, or deleted.
  - **Done:** Shows completed tasks (or includes completed tasks alongside your current filter) so you can review or reopen them.

---

## Task Details Sheet

Tap any task card to open its detail sheet. The top section holds **Title**, **Priority** (**Low**, **Medium**, **High**, or **Project** to inherit the parent project's priority), **Who**, **Due by**, **Project / List**, and **Tags**. If other tasks depend on this one, a **Needed by** badge appears next to the title so you can inspect downstream tasks with one tap.

Below the quick properties are four tabs:

### 1. Notes
- Supports simple text formatting (`**bold**`, bullet lists, and clickable links).
- The **first line of Notes** automatically previews right under the title on task and project cards (in **Detailed** list density), so you can put a quick summary on line 1 and longer details below.
- Automatically turns web links, email addresses, phone numbers, and dates into tappable links (tapping a date opens Google Calendar).
- Tap anywhere on the rendered preview (or tap **Edit**) to switch into the editor.

### 2. Checklist
- Switch each checklist between two modes:
  - **• List** *(any order)*: For items that don't need a fixed sequence — checked items sink to the bottom out of your way, and **Clear checked** cleans them up in one tap.
  - **1. Steps** *(in sequence)*: For step-by-step procedures — items stay numbered in order as you check them off, with **↑ / ↓** buttons to reorder.
- Add multiple items at once by separating them with commas (e.g., `paper towels, olive oil, eggs`), and tap any item to rename it inline.
- Each checkmark is saved individually, so two people checking off items at the same time won't overwrite each other.

### 3. Blockers
Tasks can wait on three kinds of blockers, and automatically reappear in **Next** once every blocker is cleared:
- **Task:** Search for a prerequisite task. Household prevents circular dependencies and lets you clear a blocker anytime with **×** if plans change *(if a prerequisite task's project is put on hold, cancelled, or deleted, a **Waive** button also appears right on the task card)*.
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
  - **Detailed** *(default)* shows the first line of **Notes**, project/due/blocker metadata pills, and full-size cards.
  - **Compact** hides the Notes preview line and extra badges, moves checklist progress and project counts inline next to titles, and shrinks spacing so you can scan long lists at a glance.
- **Push Alerts (this device):** Tap **Enable Alerts** to turn on push notifications for this phone or browser. Once enabled, tap **Alerts On · Test** anytime to send a test alert, or tap **Disable** to turn alerts off on this device.
- **Past Alerts:** Opens a full-screen, scrollable history of all past push notifications and Morning Briefings — useful because iOS and Android banners often truncate longer alerts.
- **Morning Briefing:** Toggle **Daily push** on and pick your preferred local time. On days with relevant tasks, Household sends one summary push (Due today, newly visible, high-priority, and due tomorrow) and replaces individual 24-hour due-soon alerts. Quiet days send nothing.
- **Connect & Help (`QR Code & Link` / `Help & Guides`):**
  - **QR Code & Link** displays a scannable QR code (and 1-tap **Copy Link**) for your Household server URL so another household member can point their phone camera at your screen instead of typing the address.
  - **Help & Guides** opens the built-in **Walkthroughs**, **User Guide**, and **Agent Guide** right inside the app.
- **Developer:**
  - **Show IDs:** Displays subtle item numbers (like `t-12` or `p-3`) on cards — mainly useful if you also manage tasks from a computer terminal.
  - **Events:** Filterable history (**All**, **Automations**, **Blockers**, **Tasks**) showing what changed and who — or which automatic check — changed it.
- **Trash:** Deleting a task, project, or list moves it to **Trash** rather than erasing it immediately. From here you can **Restore** individual items, delete them permanently, or **Empty Trash**.
- **Reload App:** Forces the app to reload fresh from your Household server.

---

## Offline Support & Live Sync

- **Real-time updates:** Changes made by any household member or the Agent appear automatically on every open phone and browser without needing to refresh. You can also **pull down to refresh** at the top of any list.
- **Offline queueing:** If your server is temporarily unreachable, an orange banner appears at the top. You can keep checking off tasks, adding items, and typing Agent messages — edits and Agent questions are saved on your device and sent automatically once reconnected (with **Retry** / **Clear** controls if needed).
- **Conflict protection:** If two people edit the same task at the exact same moment, Household warns you before overwriting newer changes.
- **Android Back gesture:** Swiping Back on Android dismisses open popups, detail sheets, and the Agent sheet cleanly instead of exiting the app.

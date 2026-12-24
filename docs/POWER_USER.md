# Household Power-User Guide

Practical workflows and shortcuts once you're comfortable with the basics in the [User Guide](USER_GUIDE.md) and [Walkthroughs](WALKTHROUGHS.md).

---

## 1. Scaffold a Whole Project from One Checklist

Fastest way to spin up a multi-task or multi-step project:

1. Create a single task with the project's name (inside an existing project if you want it to inherit **Priority** or **Place**).
2. Open its **Checklist** tab.
   - Choose **`• Items`** for **parallel** tasks (all immediately actionable).
   - Choose **`1. Steps`** for **sequential** tasks (chained with blockers so only step 1 starts in **Next**).
3. Paste a **comma-separated** list (for example: `Drain tank, Replace anode rod, Refill tank, Check for leaks`) and press **Enter**.
4. Tap **Turn into Project (N)…** at the bottom of the Checklist tab and confirm.

**What happens atomically:**
- A new **Project** is created inheriting the task's `scope`, base effective `priority`, effective `place`, and `notes`.
- Each **unchecked** item becomes a task inheriting `priority` and `place` from the new Project (checked items are skipped).
- In **`1. Steps`** mode, step 2 waits on step 1, step 3 waits on step 2, and any existing task that was waiting on the original task automatically re-points to the final step.
- The original task moves to **Trash**.

---

## 2. Build & Walk Blocker Chains

When you realize a task is waiting on something that doesn't exist yet, you don't need to leave the task:

1. Open the task → **Blockers → Task**.
2. Type the new task's name into **Search or create prerequisite task...**.
3. Tap **`+ Create "<name>" as blocker`** (or just press **Enter** / **+ Add** when there's no exact match).

The prerequisite task inherits the open task's **project**, **Who/scope**, **priority** (including `inherit`), and **place** override, and is linked immediately.

- **Walk the block chain:** Tap any `task` blocker (on a blocked card or inside **Blockers**) to jump *up* to its prerequisite; tap the **🔓 N** badge to jump *down* to tasks waiting on it.

---

## 3. Batch-Add Items Inside a Project or List with `#tags`

When viewing a specific **Project** or **List**, the inline quick-add bar sits right at the top:

- Type `Buy mulch #yard #errand` and press **Enter** — tags are parsed automatically and focus stays in the box so you can enter several items in a row.
- New items automatically inherit the project/list, default **Who**, **priority** (`inherit`), and any active `#tag` filters.

---

## 4. Combine Timing Controls (`Defer until` + `Due by` + `Remind me at`)

These three fields do distinct jobs and pair well:

- **`Defer until`** *(top grid)*: Keeps a task out of **Next** until the morning it actually becomes actionable — tap **Tomorrow** to clear something off today's list with no fake deadline, or check **Also due then** when it's both deferred and due the same day.
- **`Due by`** *(Schedule tab)*: Sets the real deadline (with a **Same as defer** shortcut). Open tasks overdue, due today, or due tomorrow are automatically boosted to **High** priority — no need to manually flag them High.
- **`Remind me at`** *(Schedule tab)*: Fires a push notification at an exact date and time (and warns if push alerts aren't enabled on this device).
- **Repeating chores:** Use **Repeat → Daily / every N days** (or weekly/monthly/yearly) with **Every `N`** for intervals like *"every 2 days"*. Pick **After completion** when the next interval should measure from when you *actually finished* rather than a fixed calendar date, and add **Show early** so upcoming tasks reappear a few days ahead of due.

---

## 5. Reliable Email Blockers

Read-only Gmail blockers automatically unblock tasks when a matching reply arrives:

- Keep queries narrow (for example: `from:adjuster@firm.com` or `subject:"policy renewal"`).
- Tap **Test** right inside **Blockers → Email** to confirm the query matches real mail (and isn't matching unrelated threads) before saving.
- Not sure how to write the query? Tap **Ask Agent to set up email blocker…** to hand the task context straight to the Agent.

---

## 6. Desktop Keyboard Flow

- **`Esc`** closes the topmost open dialog or sheet — peeling off nested layers cleanly (tag suggestion dropdown → confirm dialog → detail sheet → Preferences/Help/etc.). Inline handlers (canceling a checklist edit, clearing the filter box) still take precedence on the first `Esc`.
- **`Enter`** submits inline quick-add items, checklist entries, and blocker forms.

---

## 7. `List` vs. `Project` (and Converting Anytime)

- Use **Lists** (`status: list`) for reference collections (*To Watch*, *Books*, *Restaurants*, *Gift Ideas*) so they stay completely out of **Next**, **Blocked**, and **Morning Briefings**.
- When editing an item inside a **List**, **Defer until**, **Blockers**, and **Schedule** automatically stay hidden.
- You can convert a **List ↔ Project** anytime in the edit dialog without losing its items.

---

## 8. Places & Geofency Tips

Household supports place-based filtering under **⚙ Preferences → General → Location / Places**:

- **Server override vs. local view toggle:**
  - **At Home / Away** (inside **Preferences → General → Location / Places**) updates server presence immediately (online-only; never queued offline). The next Geofency webhook automatically takes over, and a stale-write check prevents an old tap from overwriting a newer webhook.
  - **Show all / Hide** (in the compact chip on **Next**) is strictly a local toggle on this device (`localStorage`) that works even offline. The chip takes **0px** whenever no away tasks exist.
- **Adding more places:** Add a `"places"` array to `data/household_config.json` (e.g., `[{"slug": "home", "label": "Home"}, {"slug": "work", "label": "Work"}]`) and add the matching zone name in Geofency.
- **Checking reliability:** Use `hh presence status` and `hh presence log -n 30` to inspect delivery latency and spot any duplicate or missed transitions. See [INSTALL.md](INSTALL.md#location--places--geofency-webhook-optional) for setup and HTTP Basic Auth details.

---

## 9. Developer & Terminal Power Tools

- **In Preferences → Tools → Developer:**
  - **Show IDs** displays compact `t-N`, `p-N`, `d-N` identifiers on cards — handy when referencing exact items in CLI commands or Agent chats.
  - **Events** opens the filterable audit log (**All**, **Automations**, **Blockers**, **Tasks**).
- **In Preferences → Alerts → Past Alerts:**
  - Shows full, untruncated push notification and Morning Briefing history.
- **Bulk scripting & ops:**
  - Run `hh skill` for the full CLI reference, or `hh skill --api` for live `HouseholdEngine` Python method signatures (recommended for bulk imports/migrations with full validation and `activity_log` auditing).
  - Run `hh backup run` / `hh backup list` / `hh backup restore` for verified online SQLite hot backups (see [ADMIN.md](ADMIN.md)).

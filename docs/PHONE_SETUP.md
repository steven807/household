# Household App — Phone Setup Guide (iOS & Android)

> **TL;DR (~2 minutes):** Install the free **Tailscale** app and sign in → open your household URL in **Safari** (iPhone) or **Chrome** (Android) → **Add to Home Screen / Install app** → open the new icon, pick your name under **⚙ Preferences**, and tap **Enable Alerts**.

This is a one-time, ~2-minute setup to put the private **Household** app on your iPhone or Android Home Screen with native push notifications.

---

## Before You Start (Household Admin — 30 seconds)
1. Open the Tailscale Admin Console: **https://login.tailscale.com/admin/users**
2. Click **Invite external users** (or **Invite users**) and send an invite to each household member's email address (Apple, Google, or Microsoft account).

---

## Step 1: Install Tailscale (iOS & Android)
- Open the email invite from Tailscale (or install the free **Tailscale** app from the App Store / Google Play).
- Open **Tailscale**, sign in with your invited account, and accept the prompt to join the household tailnet.
- Allow the VPN configuration prompt when asked, and confirm Tailscale is **Active / On**. *(It only routes private household traffic — your normal internet browsing stays untouched.)*

> **Can't install Tailscale on a work phone?** If your household admin enabled [Tailscale Funnel + Lightweight Auth](INSTALL.md#optional-reaching-household-without-a-vpn-tailscale-funnel--lightweight-auth), skip Step 1 — go straight to Step 2 and enter your household passphrase once when prompted (or open the one-tap sign-in link from your admin).

---

## Step 2: Add Household to Your Home Screen

> **Quick tip:** Already have Household open on a computer or another phone? Tap **⚙ Preferences → Tools → QR Code & Link** and scan the QR code with this phone's camera instead of typing the URL.

### iPhone / iPad (Safari)
1. Open **Safari** *(must be Safari, not Chrome, so iPhone lets you install Household to your Home Screen)*.
2. Go to **`https://<your-host>.<your-tailnet>.ts.net`**.
3. Tap the **Share** button (square with an up arrow — on the compact bar, tap **`•••`** first, then **Share**).
4. Scroll down and tap **Add to Home Screen**, make sure **Open as Web App** is **On**, and tap **Add**.

### Android (Chrome)
1. Open **Chrome** and go to **`https://<your-host>.<your-tailnet>.ts.net`**.
2. Tap the **⋮** menu in the top-right corner and choose **Install app** *(or **Add to Home screen → Install**)*.
3. Tap **Install** — Android places a standalone **Household** icon on your Home Screen (swiping Back inside the app dismisses open modals and sheets just like a native app).

---

## Step 3: Select Your Name & Turn On Push Alerts
1. Close the browser and open the new **Household** icon from your Home Screen.
2. Tap **⚙ Preferences** in the top-right corner.
3. Select your name (remembered automatically on this device).
4. Switch to the **Alerts** tab, tap **Enable Alerts**, then tap **Allow** when prompted for notification permission.
5. *(Optional)* Tap **Alerts On · Test** to verify delivery, and toggle **Morning Briefing** on at your preferred local time.
6. *(Recommended on iOS)* Open **Settings → Notifications → Household**, enable **Lock Screen**, **Notification Center**, and **Sounds**, and set **Banner Style** to **Persistent** so alerts don't vanish before you read them.

---

## Everyday Use
- **Next:** Shows only tasks that are ready right now (high-priority and due-soon items highlighted at the top).
- **Projects & Lists:** Tap any project or list card to open its items; tap the pencil icon to edit the project or list itself. Tap any task to view or edit its notes, checklist, tags, due date, repeat schedule, or blockers.
- **Completing & Undoing:** Tap the circular **checkmark** on the right side of any task to mark it done — an **Undo** banner appears briefly if you tapped by mistake, or you can view and tap a green checkmark under **Browse → Done** to reopen it anytime.
- **`+` & Quick-Add:** Tap the floating **`+`** button in the bottom-right corner to add a task, project, or list (or use the quick-add row at the top of any open project or list). New items default to you under **Who**, or `Shared` when added inside a `Shared` project.
- **Search & Browse:** Use the **Search** bar at the top to search or filter by **Who** and `#tags`, and **Browse** in the bottom bar for **Upcoming**, **Blocked**, **No project**, **Done**, **Lists**, and **Projects**.
- **Past Alerts:** Open **⚙ Preferences → Alerts → Past Alerts** anytime to read full, untruncated past notifications and Morning Briefings.
- **Agent:** Tap **Agent** in the top bar to ask or instruct the AI assistant in plain English. Examples:
  - *"Add a shared task to schedule the roof inspection"*
  - *"What are we still waiting on for the insurance claim?"*
  - *"Remind me to call the dentist next Monday"*
- **If you see an orange "Offline" banner:** Your household server is temporarily unreachable. You can still check things off, add tasks, or queue questions — they'll sync automatically once reconnected.

> Ready for hands-on guides (*Your First 5 Minutes*, *Working Together as a Household*, *Dependencies & Blockers*, *Shared Checklists*, *Projects & Shared Lists*, *Search, Filters & Views*, and *Dates, Schedules & Repeating Tasks*)? See **[Walkthroughs](WALKTHROUGHS.md)**. For a complete feature reference (Compact list density, clickable notes, recurring schedules, Trash, and Developer tools), see the **[User Guide](USER_GUIDE.md)**, for shortcuts and automation tips see **[Power User](POWER_USER.md)**, and for optional AI Agent examples see the **[Agent Guide](AGENT.md)** — all built right into the app under **⚙ Preferences → Help**.

# Household App — iPhone Setup Guide

This is a one-time, ~2-minute setup to put the private **Household** app on your iPhone Home Screen with push notifications.

---

## Before You Start (Household Admin — 30 seconds)
1. Open the Tailscale Admin Console: **https://login.tailscale.com/admin/users**
2. Click **Invite external users** (or **Invite users**) and send an invite to each household member's email address (Apple or Google account).

---

## iPhone Setup (4 Quick Steps)

### 1. Install Tailscale
- Open the email invite from Tailscale (or go directly to the App Store) and install the free **Tailscale** app.
- Open **Tailscale**, sign in with your invited Apple/Google account, and accept the prompt to join the household tailnet.
- When iOS asks to allow Tailscale to add a VPN configuration, tap **Allow**.
- Make sure the switch at the top of Tailscale is **Active / On**. *(It only handles private household connections—your normal internet browsing stays untouched.)*

### 2. Open the Household App in Safari
- Open **Safari** (it needs to be Safari, not Chrome, for the Home Screen step).
- Go to:
  **`https://<your-host>.<your-tailnet>.ts.net`**

### 3. Add It to Your Home Screen
- Tap the **Share** button at the bottom of Safari (the square with an up arrow—if you don't see it on the compact bar, tap **`•••`** on the right of the address bar first, then **Share**).
- Scroll down and tap **Add to Home Screen**.
- Make sure **Open as Web App** is toggled **On**, then tap **Add** in the top-right corner. You'll now see a blue **Household** icon on your Home Screen.

### 4. Select Your Name & Turn On Alerts
- Close Safari and open the new **Household** icon from your Home Screen.
- Tap **⚙ Preferences** in the top-right corner.
- Select your name (it will remember this automatically on your phone).
- Tap **Enable Alerts**, then tap **Allow** when iOS asks for notification permission.
- *(Optional)* Tap **Alerts On — Tap to Send Test** to send yourself a test notification, and optionally toggle **Morning Briefing** on at your preferred local time.

---

## Everyday Use
- **Next:** Shows only tasks that are ready right now (high-priority and due-soon items highlighted at the top).
- **Tap any task or project** to view/edit its detailed notes, checklist, project assignment, tags, due date, repeat schedule, or blockers.
- **Done (button & tab):** Tap **Done** on any task to check it off—if you tapped it by mistake, open the **Done** tab and tap **Reopen**.
- **+ Add:** Quickly add a task (or a project when on the **Projects** tab). Defaults to your personal scope; switch to **Shared** or another member if needed.
- **Ask Agent (bottom bar):** Type anything in plain English or tap **Agent** to open the full-screen conversation. Examples:
  - *"Add a shared task to schedule the roof inspection"*
  - *"What are we still waiting on for the insurance claim?"*
  - *"Remind me to call the dentist next Monday"*
- **If you see an orange "Offline" banner:** Your household server is temporarily unreachable. You can still check things off, add tasks, or queue questions—they'll sync automatically once reconnected.

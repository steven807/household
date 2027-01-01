/** Refresh, preferences, activity/trash sheets, quick-add, and task/project mutations. */

import qrcode from "qrcode-generator";

import { updateAlertButtonState } from "./agent-live";
import { defaultScopeForProject, openProjectEmptyPrompt } from "./detail-modal";
import { detailState, hasPendingChecklistOps, renderDetailChecklist } from "./detail-tabs";
import {
  buildDependencyResolvePayload,
  buildProjectMovePayload,
  buildTaskCreatePayload,
} from "./payloads";
import { byId, inputEl, maybeById, maybeInputEl } from "./dom";
import {
  collectKnownTags,
  collectTagsFromTasks,
  escapeHtml,
  idTag,
  normalizeTagSlug,
  renderGuideDocument,
  scopeBadge,
} from "./format";
import { pushNavState } from "./history";
import { render, syncTabHighlights } from "./render";
import {
  PERSONAL_ONLY_KEY,
  PLACE_SHOW_ALL_KEY,
  app,
  defaultFilterState,
  deriveTaskLists,
  getConfiguredPlaces,
  getViewerPresence,
  isFeatureEnabled,
  placeLabel,
  saveCache,
  toast,
} from "./state";
import {
  api,
  enqueueAction,
  flushAgentOutbox,
  flushOutbox,
  getAuthStatusLabel,
  isConnectivityError,
  refreshAuthStatus,
  setOffline,
} from "./sync";
import type {
  ActiveTab,
  ActivityEntry,
  ApiError,
  CompleteTaskResult,
  GmailAuthErrorInfo,
  NotificationEntry,
  PresenceEntry,
  Project,
  ReopenTaskResult,
  Task,
} from "./types";

let refreshSeq = 0;

export async function refresh(): Promise<void> {
  const seq = ++refreshSeq;
  try {
    const [projects, allTasks, presenceRows, gmailHealth, warningsResp] = await Promise.all([
      api<Project[]>("/api/projects"),
      api<Task[]>("/api/tasks"),
      api<PresenceEntry[]>("/api/presence").catch(() => null),
      isFeatureEnabled("gmail")
        ? api<{ errors?: GmailAuthErrorInfo[] }>("/api/gmail/health").catch(() => null)
        : Promise.resolve({ errors: [] }),
      api<{ warnings?: import("./types").SystemWarningInfo[] }>("/api/warnings").catch(() => null),
    ]);
    if (seq !== refreshSeq) return;
    const { nextActions, blockedTasks, completedTasks } = deriveTaskLists(allTasks);
    app.stateCache = {
      projects,
      allTasks,
      nextActions,
      blockedTasks,
      completedTasks,
      presence: presenceRows !== null ? presenceRows : app.stateCache.presence || [],
      gmailAuthErrors:
        gmailHealth !== null && Array.isArray(gmailHealth.errors)
          ? gmailHealth.errors
          : app.stateCache.gmailAuthErrors || [],
      systemWarnings:
        warningsResp !== null && Array.isArray(warningsResp.warnings)
          ? warningsResp.warnings
          : app.stateCache.systemWarnings || [],
      lastSyncedAt: new Date().toISOString(),
    };
    saveCache();
    setOffline(false);
    // Live-sync open checklist if another device updated it (unless local checklist ops are pending sync)
    if (
      detailState.target &&
      detailState.target.mode === "edit" &&
      detailState.target.kind === "task" &&
      detailState.target.id
    ) {
      const targetId = detailState.target.id;
      const pendingChecklist = hasPendingChecklistOps(targetId);
      const liveTask = (app.stateCache.allTasks || []).find((t) => t.id === targetId);
      if (!pendingChecklist && liveTask && liveTask.metadata) {
        if (Array.isArray(liveTask.metadata.checklist)) {
          detailState.checklist = liveTask.metadata.checklist
            .map((i) => ({ id: String(i.id || ""), text: String(i.text || ""), done: Boolean(i.done) }))
            .filter((i) => i.text);
        }
        detailState.checklistOrdered = Boolean(liveTask.metadata.checklist_ordered);
        renderDetailChecklist();
      }
    }
  } catch (rawErr) {
    if (seq !== refreshSeq) return;
    const err = rawErr as ApiError;
    if (isConnectivityError(err)) {
      setOffline(true);
    } else {
      toast(`Error: ${err.message}`);
    }
  }
  render();
}

export async function syncAndRefresh(showFeedback = false): Promise<void> {
  if (app.outbox.length > 0) {
    await flushOutbox();
  }
  await refresh();
  if (!app.isOffline && app.agentOutbox.length > 0 && app.agentStatus !== "error") {
    flushAgentOutbox();
  }
  if (showFeedback) {
    toast(app.isOffline ? "Still offline — server unreachable" : "Refreshed");
  }
}

export async function trackWarningAsTask(warningKey: string): Promise<void> {
  if (!warningKey) return;
  try {
    const actor = encodeURIComponent(app.activeUser || "system-warning");
    const res = await api<{ created?: boolean; task?: { id?: string; title?: string } }>(
      `/api/warnings/${encodeURIComponent(warningKey)}/track?actor=${actor}`,
      { method: "POST" }
    );
    await refresh();
    const title = res?.task?.title || "Task";
    toast(res?.created ? `Tracked as task: ${title}` : `Already tracked: ${title}`);
  } catch (err) {
    toast(`Could not track warning: ${(err as Error).message}`);
  }
}

export async function syncSubscriptionScope(user: string): Promise<void> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) {
      await api("/api/push/subscribe", {
        method: "POST",
        body: JSON.stringify({ scope: user, subscription: sub.toJSON() }),
      });
    }
  } catch {
    // ignore push subscription sync failure
  }
}

export async function syncDeviceTimezone(user?: string): Promise<void> {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!tz) return;
    await api("/api/settings/timezone", {
      method: "POST",
      body: JSON.stringify({
        timezone: tz,
        scope: user || app.activeUser,
        set_default_if_unset: true,
        actor: user || app.activeUser,
      }),
    });
  } catch {
    // ignore timezone sync failure
  }
}

export function setActiveUser(user: string): void {
  app.activeUser = user;
  localStorage.setItem("hh_active_user", user);
  const hdrUser = maybeById("header-user-label");
  if (hdrUser) hdrUser.textContent = user || "Household";
  document.querySelectorAll<HTMLButtonElement>("#prefs-user-toggle button").forEach((btn) => {
    btn.classList.toggle("active", (btn.dataset.member || "").toLowerCase() === user.toLowerCase());
  });
  syncSubscriptionScope(user);
  syncDeviceTimezone(user);
  if (maybeById("prefs-modal")?.classList.contains("open")) {
    loadDigestPrefs(user);
    renderPrefsPresenceControls();
  }
  render();
}

export async function loadDigestPrefs(user = app.activeUser): Promise<void> {
  const labelEl = maybeById("prefs-digest-user");
  const cb = maybeInputEl("prefs-digest-enabled");
  const timeEl = maybeInputEl("prefs-digest-time");
  if (labelEl) labelEl.textContent = user;
  if (!cb || !timeEl) return;
  try {
    const cfg = await api<{ enabled?: boolean; time?: string }>(
      `/api/settings/digest?scope=${encodeURIComponent(user)}`
    );
    cb.checked = Boolean(cfg.enabled);
    timeEl.value = cfg.time || "08:00";
    timeEl.disabled = !cb.checked;
  } catch {
    // ignore offline digest fetch error
  }
}

export async function saveDigestPrefs(): Promise<void> {
  const cb = maybeInputEl("prefs-digest-enabled");
  const timeEl = maybeInputEl("prefs-digest-time");
  if (!cb || !timeEl) return;
  const enabled = Boolean(cb.checked);
  const time = timeEl.value || "08:00";
  timeEl.disabled = !enabled;
  try {
    const saved = await api<{ enabled?: boolean; time?: string }>("/api/settings/digest", {
      method: "POST",
      body: JSON.stringify({ scope: app.activeUser, enabled, time, actor: app.activeUser }),
    });
    toast(saved.enabled ? `Morning Briefing on (${saved.time})` : "Morning Briefing off");
  } catch (rawErr) {
    const err = rawErr as Error;
    toast(`Could not save briefing setting: ${err.message}`);
  }
}

function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const diffMin = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
  if (diffMin < 1) return "just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 48) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  return `${diffDay}d ago`;
}

export function renderPrefsPresenceControls(): void {
  const list = maybeById("prefs-places-status-list");
  if (!list) return;
  const places = getConfiguredPlaces();
  list.innerHTML = places
    .map((pl) => {
      const entry = getViewerPresence(pl.slug);
      const stateText = !entry
        ? "Unknown"
        : `${entry.present ? "Present" : "Away"} · ${entry.source} · ${formatRelativeTime(entry.updated_at)}`;
      const dotCls = entry && entry.present ? "prefs-dot ok" : "prefs-dot";
      const atCls = entry && entry.present ? "active" : "";
      const awayCls = entry && !entry.present ? "active" : "";
      const disabledAttr = app.isOffline ? "disabled" : "";
      return `
        <div class="prefs-place-row">
          <div class="prefs-place-info">
            <div class="prefs-place-name"><span class="${dotCls}" aria-hidden="true"></span>${escapeHtml(pl.label)}</div>
            <div class="prefs-place-meta">${escapeHtml(stateText)}</div>
          </div>
          <div class="user-toggle prefs-seg" role="group" aria-label="${escapeHtml(pl.label)} presence">
            <button type="button" class="${atCls}" ${disabledAttr} data-action="set-manual-presence" data-slug="${escapeHtml(pl.slug)}" data-present="true">At ${escapeHtml(pl.label)}</button>
            <button type="button" class="${awayCls}" ${disabledAttr} data-action="set-manual-presence" data-slug="${escapeHtml(pl.slug)}" data-present="false">Away</button>
          </div>
        </div>
      `;
    })
    .join("");
}

export function applyPersonalOnly(): void {
  const allBtn = maybeById("scope-filter-all");
  const personalBtn = maybeById("scope-filter-personal");
  if (allBtn) allBtn.classList.toggle("active", !app.personalOnly);
  if (personalBtn) personalBtn.classList.toggle("active", app.personalOnly);
}

export function setPersonalOnly(flag: boolean): void {
  app.personalOnly = !!flag;
  try {
    localStorage.setItem(PERSONAL_ONLY_KEY, app.personalOnly ? "true" : "false");
  } catch {
    // ignore storage quota errors
  }
  applyPersonalOnly();
  render();
}

export function togglePersonalOnly(): void {
  setPersonalOnly(!app.personalOnly);
}

export function togglePlaceShowAll(): void {
  app.placeShowAll = !app.placeShowAll;
  try {
    localStorage.setItem(PLACE_SHOW_ALL_KEY, app.placeShowAll ? "true" : "false");
  } catch {
    // ignore storage quota errors
  }
  render();
}

export async function setManualPresence(slug: string, present: boolean): Promise<void> {
  if (app.isOffline) {
    toast("Presence override requires a connection — tap 'Show all' offline");
    return;
  }
  const existing = getViewerPresence(slug);
  try {
    const res = await api<PresenceEntry & { stale?: boolean }>("/api/presence", {
      method: "POST",
      body: JSON.stringify({
        member: app.activeUser,
        place: slug,
        present,
        expected_updated_at: existing ? existing.updated_at : null,
      }),
    });
    if (res.stale) {
      toast("Kept newer Geofency update");
    } else {
      toast(`${placeLabel(slug)}: ${present ? "Present" : "Away"}`);
    }
    await refresh();
    renderPrefsPresenceControls();
  } catch (rawErr) {
    const err = rawErr as ApiError;
    if (isConnectivityError(err)) {
      setOffline(true);
      toast("Presence override requires a connection — tap 'Show all' offline");
    } else {
      toast(`Error: ${err.message}`);
    }
  }
}

function renderPrefsSyncInfo(): void {
  const syncInfo = maybeById("prefs-sync-info");
  if (!syncInfo) return;
  const last = app.stateCache.lastSyncedAt
    ? new Date(app.stateCache.lastSyncedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : "Never";
  const backendVal = `${app.isOffline ? "Offline" : "Connected"}${app.outbox.length ? ` (${app.outbox.length} queued)` : ""}`;
  const backendDot = app.isOffline ? "warn" : "ok";
  const agentStateLabel = app.agentStatus === "error" ? "Unavailable" : app.isOffline ? "Offline" : "Ready";
  const agentVal = `${agentStateLabel}${app.agentOutbox.length ? ` (${app.agentOutbox.length} queued)` : ""}`;
  const agentDot = agentStateLabel === "Ready" ? "ok" : "warn";
  const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const rows: Array<{ key: string; val: string; dot?: string }> = [
    { key: "Backend", val: backendVal, dot: backendDot },
    ...(isFeatureEnabled("agent") ? [{ key: "Agent", val: agentVal, dot: agentDot }] : []),
    { key: "Auth", val: getAuthStatusLabel() },
    { key: "Last sync", val: last },
    { key: "Timezone", val: localTz },
  ];
  syncInfo.innerHTML = rows
    .map(
      (r) => `
        <div class="prefs-kv-row">
          <span class="prefs-kv-key">${escapeHtml(r.key)}</span>
          <span class="prefs-kv-val">${r.dot ? `<span class="prefs-dot ${r.dot}" aria-hidden="true"></span>` : ""}${escapeHtml(r.val)}</span>
        </div>
      `
    )
    .join("");
}

type PrefsTab = "general" | "alerts" | "tools" | "help";
let activePrefsTab: PrefsTab = "general";

export function setPrefsTab(tab: PrefsTab): void {
  activePrefsTab = tab;
  document.querySelectorAll<HTMLButtonElement>(".prefs-tabs .detail-tab").forEach((btn) => {
    const active = btn.dataset.ptab === tab;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });
  (["general", "alerts", "tools", "help"] as const).forEach((t) => {
    const pane = maybeById(`prefs-pane-${t}`);
    if (pane) pane.classList.toggle("active", t === tab);
  });
  const body = document.querySelector<HTMLElement>("#prefs-modal .prefs-body");
  if (body) body.scrollTop = 0;
}

export function openPrefsModal(): void {
  if (reopenHelpOnPrefs) {
    openHelpSheet(activeHelpTab);
    return;
  }
  setPrefsTab(activePrefsTab);
  updateAlertButtonState();
  loadDigestPrefs(app.activeUser);
  renderPrefsPresenceControls();
  renderPrefsSyncInfo();
  byId("prefs-modal").classList.add("open");
  refreshAuthStatus().then(() => {
    if (maybeById("prefs-modal")?.classList.contains("open")) {
      renderPrefsSyncInfo();
    }
  });
}

export function closePrefsModal(): void {
  byId("prefs-modal").classList.remove("open");
}

export function openQrModal(): void {
  closePrefsModal();
  const url = window.location.origin;
  const qr = qrcode(0, "M");
  qr.addData(url);
  qr.make();
  const svgWrap = maybeById("qr-svg");
  if (svgWrap) {
    svgWrap.innerHTML = qr.createSvgTag({ scalable: true, margin: 2 });
    const svg = svgWrap.querySelector("svg");
    if (svg) {
      svg.style.width = "100%";
      svg.style.height = "100%";
      svg.style.display = "block";
    }
  }
  const urlEl = maybeById("qr-url");
  if (urlEl) urlEl.textContent = url;
  byId("qr-modal").classList.add("open");
}

export function closeQrModal(): void {
  maybeById("qr-modal")?.classList.remove("open");
}

export async function copyQrUrl(): Promise<void> {
  const url = window.location.origin;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(url);
      toast("App link copied");
      return;
    }
  } catch {
    // Fall back below
  }
  toast(url);
}

type HelpDocSlug = "walkthroughs" | "user-guide" | "power-user" | "agent";
const helpDocCache: Partial<Record<HelpDocSlug, string>> = {};
const helpGuideState: Partial<Record<HelpDocSlug, { scrollTop: number; openIndices: number[] }>> = {};
let activeHelpTab: HelpDocSlug = "walkthroughs";
let renderedHelpTab: HelpDocSlug | null = null;
let reopenHelpOnPrefs = false;

function saveHelpGuideState(): void {
  if (!renderedHelpTab) return;
  const container = maybeById("help-content");
  if (!container) return;
  const scrollArea = container.parentElement;
  const openIndices: number[] = [];
  container.querySelectorAll<HTMLDetailsElement>("details.guide-section").forEach((el, idx) => {
    if (el.open) openIndices.push(idx);
  });
  helpGuideState[renderedHelpTab] = {
    scrollTop: scrollArea ? scrollArea.scrollTop : 0,
    openIndices,
  };
}

function restoreHelpGuideState(tab: HelpDocSlug): void {
  const container = maybeById("help-content");
  if (!container) return;
  const saved = helpGuideState[tab];
  const scrollArea = container.parentElement;
  if (saved) {
    const openSet = new Set(saved.openIndices);
    container.querySelectorAll<HTMLDetailsElement>("details.guide-section").forEach((el, idx) => {
      el.open = openSet.has(idx);
    });
    if (scrollArea) scrollArea.scrollTop = saved.scrollTop;
  } else if (scrollArea) {
    scrollArea.scrollTop = 0;
  }
}

export function openHelpSheet(tab: HelpDocSlug = "walkthroughs"): void {
  reopenHelpOnPrefs = false;
  closePrefsModal();
  byId("help-sheet").classList.add("open");
  setHelpTab(tab);
}

export function closeHelpSheet(): void {
  saveHelpGuideState();
  reopenHelpOnPrefs = true;
  maybeById("help-sheet")?.classList.remove("open");
}

export function backToPrefsFromHelp(): void {
  saveHelpGuideState();
  reopenHelpOnPrefs = false;
  maybeById("help-sheet")?.classList.remove("open");
  openPrefsModal();
}

export async function setHelpTab(tab: HelpDocSlug): Promise<void> {
  const helpSheet = maybeById("help-sheet");
  if (renderedHelpTab && helpSheet?.classList.contains("open")) {
    saveHelpGuideState();
  }
  activeHelpTab = tab;
  maybeById("help-tab-walkthroughs")?.classList.toggle("active", tab === "walkthroughs");
  maybeById("help-tab-user-guide")?.classList.toggle("active", tab === "user-guide");
  maybeById("help-tab-power-user")?.classList.toggle("active", tab === "power-user");
  maybeById("help-tab-agent")?.classList.toggle("active", tab === "agent");
  const container = maybeById("help-content");
  if (!container) return;
  const cached = helpDocCache[tab];
  if (cached) {
    container.innerHTML = renderGuideDocument(cached, false);
    renderedHelpTab = tab;
    restoreHelpGuideState(tab);
    return;
  }
  renderedHelpTab = null;
  container.innerHTML = `<div class="empty">Loading guide…</div>`;
  try {
    const res = await api<{ markdown: string }>(`/api/docs/${tab}`, {}, 5000);
    helpDocCache[tab] = res.markdown || "";
    if (activeHelpTab === tab) {
      container.innerHTML = renderGuideDocument(helpDocCache[tab] || "", false);
      renderedHelpTab = tab;
      restoreHelpGuideState(tab);
    }
  } catch {
    if (activeHelpTab === tab) {
      container.innerHTML = `<div class="empty">Unable to load guide right now. Reconnect to your Household server and try again.</div>`;
    }
  }
}

let notificationRows: NotificationEntry[] = [];
let notificationsHasMore = false;
const NOTIFICATIONS_PAGE_SIZE = 30;

export async function openNotificationsSheet(): Promise<void> {
  closePrefsModal();
  byId("notifications-sheet").classList.add("open");
  await loadNotificationsSheet(false);
}

export function closeNotificationsSheet(): void {
  byId("notifications-sheet").classList.remove("open");
}

function renderNotificationRows(): void {
  const box = byId("notifications-content");
  if (!notificationRows.length) {
    box.innerHTML = `<div class="empty">No past notifications yet.</div>`;
    return;
  }
  const cards = notificationRows
    .map((n) => {
      const when = formatActivityTime(n.created_at);
      const deliveryNote =
        n.action === "push_failed"
          ? `<span class="badge badge-warn">Delivery failed</span>`
          : n.action === "push_no_devices"
            ? `<span class="badge badge-neutral">No subscribed devices</span>`
            : "";
      const errHtml =
        Array.isArray(n.errors) && n.errors.length
          ? `<div style="margin-top:6px;font-size:12px;color:var(--danger);word-break:break-word;">${escapeHtml(n.errors[0])}</div>`
          : "";
      return `
        <div class="card" style="padding:12px 14px;">
          <div class="card-main" style="width:100%;">
            <div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <div style="font-size:15px;font-weight:700;color:var(--text);">${escapeHtml(n.title)}</div>
              <span style="font-size:12px;color:var(--muted);white-space:nowrap;">${escapeHtml(when)}</span>
            </div>
            ${n.body ? `<div style="margin-top:6px;font-size:14px;line-height:1.45;color:var(--text);white-space:pre-wrap;word-break:break-word;">${escapeHtml(n.body)}</div>` : ""}
            ${errHtml}
            <div class="meta-row" style="margin-top:8px;">
              ${scopeBadge(n.scope)}
              ${deliveryNote}
            </div>
          </div>
        </div>
      `;
    })
    .join("");
  const moreBtn = notificationsHasMore
    ? `<button type="button" class="mini-btn" style="width:100%;padding:10px;margin-top:4px;" data-action="load-notifications" data-more="true">Load older notifications…</button>`
    : `<div style="text-align:center;font-size:12px;color:var(--muted);padding:8px 0;">Showing ${notificationRows.length} notification${notificationRows.length === 1 ? "" : "s"}</div>`;
  box.innerHTML = cards + moreBtn;
}

export async function loadNotificationsSheet(append = false): Promise<void> {
  const box = byId("notifications-content");
  if (!append) {
    notificationRows = [];
    notificationsHasMore = false;
    box.innerHTML = `<div class="empty">Loading notifications…</div>`;
  }
  try {
    const params = new URLSearchParams({ limit: String(NOTIFICATIONS_PAGE_SIZE) });
    if (app.activeUser) {
      params.set("scope", app.activeUser);
    }
    if (append && notificationRows.length) {
      params.set("before_id", String(notificationRows[notificationRows.length - 1].id));
    }
    const rows = await api<NotificationEntry[]>(`/api/notifications?${params.toString()}`);
    notificationsHasMore = Array.isArray(rows) && rows.length === NOTIFICATIONS_PAGE_SIZE;
    notificationRows = append ? [...notificationRows, ...(rows || [])] : rows || [];
    renderNotificationRows();
  } catch (rawErr) {
    const err = rawErr as Error;
    if (!append) {
      box.innerHTML = `<div class="empty">Could not load notifications: ${escapeHtml(err.message)}</div>`;
    } else {
      toast(`Could not load more: ${err.message}`);
    }
  }
}

let activityFilter = "all";
let activityRows: ActivityEntry[] = [];
let activityHasMore = false;
const ACTIVITY_PAGE_SIZE = 25;

export async function openActivitySheet(): Promise<void> {
  closePrefsModal();
  applyShowIds();
  byId("activity-sheet").classList.add("open");
  await loadActivitySheet(false);
}

export function closeActivitySheet(): void {
  byId("activity-sheet").classList.remove("open");
}

export function setActivityFilter(filter: string): void {
  activityFilter = filter;
  ["all", "auto", "dependency", "task"].forEach((k) => {
    const btn = maybeById(`act-filter-${k === "dependency" ? "dep" : k}`);
    if (btn) btn.classList.toggle("active", k === filter);
  });
  loadActivitySheet(false);
}

function formatActivityTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function formatActivitySummary(ev: ActivityEntry): string {
  const d = (ev.details || {}) as Record<string, unknown>;
  if (ev.entity_type === "notification") {
    const parts: string[] = [];
    if (d.title || d.body) parts.push(`${d.title || "Notification"}: ${d.body || ""}`.trim());
    if (typeof d.sent === "number") parts.push(`sent ${d.sent}/${d.matched_devices ?? d.sent}`);
    if (Array.isArray(d.errors) && d.errors.length) parts.push(`err: ${d.errors[0]}`);
    return parts.join(" · ");
  }
  const parts: string[] = [];
  if (d.note) parts.push(String(d.note));
  if (d.title) parts.push(`"${d.title}"`);
  if (d.source_query) parts.push(`query: ${d.source_query}`);
  if (d.error) parts.push(`Error: ${d.error}`);
  if (d.timezone) parts.push(`TZ: ${d.timezone}`);
  if (typeof d.ops_count === "number") parts.push(`${d.ops_count} checklist op(s)`);
  if (d.from_scope && d.to_scope) parts.push(`${d.from_scope} → ${d.to_scope}`);
  return parts.join(" · ");
}

function renderActivityRows(): void {
  const box = byId("activity-content");
  if (!activityRows.length) {
    box.innerHTML = `<div class="empty">No matching activity events yet.</div>`;
    return;
  }
  const cards = activityRows
    .map((ev) => {
      const when = formatActivityTime(ev.created_at);
      const summary = formatActivitySummary(ev);
      const isAuto = ["gmail-monitor", "reminder-monitor", "notifications", "system"].includes(
        String(ev.actor || "").toLowerCase()
      );
      const actorStyle = isAuto
        ? "background:var(--accent-soft);color:var(--accent-text);border-color:var(--accent-border);"
        : "";
      return `
        <div class="card" style="padding:10px 12px;">
          <div class="card-main">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <div style="font-size:13px;font-weight:700;">
                ${escapeHtml(ev.entity_type)}:${escapeHtml(ev.entity_id)} · ${escapeHtml(ev.action)}
              </div>
              <span style="font-size:11px;color:var(--muted);">${escapeHtml(when)}</span>
            </div>
            ${summary ? `<div style="margin-top:4px;font-size:13px;color:var(--text);word-break:break-word;">${escapeHtml(summary)}</div>` : ""}
            <div class="meta-row" style="margin-top:5px;">
              <span class="pill" style="${actorStyle}">${escapeHtml(ev.actor)}</span>
            </div>
          </div>
        </div>
      `;
    })
    .join("");
  const moreBtn = activityHasMore
    ? `<button type="button" class="mini-btn" style="width:100%;padding:10px;margin-top:4px;" data-action="load-activity" data-more="true">Load older events…</button>`
    : `<div style="text-align:center;font-size:12px;color:var(--muted);padding:8px 0;">Showing ${activityRows.length} event${activityRows.length === 1 ? "" : "s"} (end of log)</div>`;
  box.innerHTML = cards + moreBtn;
}

export async function loadActivitySheet(append = false): Promise<void> {
  const box = byId("activity-content");
  if (!append) {
    activityRows = [];
    activityHasMore = false;
    box.innerHTML = `<div class="empty">Loading activity…</div>`;
  }
  try {
    const params = new URLSearchParams({ limit: String(ACTIVITY_PAGE_SIZE) });
    if (append && activityRows.length) {
      params.set("before_id", String(activityRows[activityRows.length - 1].id));
    }
    if (activityFilter === "auto") {
      params.set("automations_only", "true");
    } else if (activityFilter === "dependency" || activityFilter === "task") {
      params.set("entity_type", activityFilter);
    }
    const rows = await api<ActivityEntry[]>(`/api/activity?${params.toString()}`);
    activityHasMore = Array.isArray(rows) && rows.length === ACTIVITY_PAGE_SIZE;
    activityRows = append ? [...activityRows, ...(rows || [])] : rows || [];
    renderActivityRows();
  } catch (rawErr) {
    const err = rawErr as Error;
    if (!append) {
      box.innerHTML = `<div class="empty">Could not load activity: ${escapeHtml(err.message)}</div>`;
    } else {
      toast(`Could not load more: ${err.message}`);
    }
  }
}

export async function openTrashSheet(): Promise<void> {
  closePrefsModal();
  byId("trash-sheet").classList.add("open");
  await loadTrashSheet();
}

export function closeTrashSheet(): void {
  byId("trash-sheet").classList.remove("open");
}

interface ManagedTagRow {
  tag: string;
  count: number;
  open_count: number;
  done_count: number;
  project_count: number;
}

let tagsSortMode: "count_desc" | "count_asc" | "alpha" = "count_desc";
let tagsIncludeDone = false;

export async function openTagsSheet(): Promise<void> {
  closePrefsModal();
  byId("tags-sheet").classList.add("open");
  syncTagsSheetControls();
  await loadTagsSheet();
}

export function closeTagsSheet(): void {
  byId("tags-sheet").classList.remove("open");
}

function syncTagsSheetControls(): void {
  maybeById("tags-sort-fewest")?.classList.toggle("active", tagsSortMode === "count_asc");
  maybeById("tags-sort-most")?.classList.toggle("active", tagsSortMode === "count_desc");
  maybeById("tags-sort-alpha")?.classList.toggle("active", tagsSortMode === "alpha");
  const inc = maybeInputEl("tags-include-done");
  if (inc) inc.checked = tagsIncludeDone;
}

export async function setTagsSort(sort: "count_desc" | "count_asc" | "alpha"): Promise<void> {
  tagsSortMode = sort;
  syncTagsSheetControls();
  await loadTagsSheet();
}

export async function toggleTagsIncludeDone(checked: boolean): Promise<void> {
  tagsIncludeDone = Boolean(checked);
  syncTagsSheetControls();
  await loadTagsSheet();
}

export async function loadTagsSheet(): Promise<void> {
  const box = byId("tags-content");
  box.innerHTML = `<div class="empty">Loading tags...</div>`;
  try {
    const qs = new URLSearchParams({
      sort: tagsSortMode,
      include_done: tagsIncludeDone ? "true" : "false",
      include_shared: "true",
    });
    const rows = await api<ManagedTagRow[]>(`/api/tags?${qs.toString()}`);
    if (!rows.length) {
      box.innerHTML = `<div class="empty">No tags found.</div>`;
      return;
    }
    box.innerHTML = rows
      .map((r) => {
        const parts: string[] = [];
        if (r.open_count) parts.push(`${r.open_count} open`);
        if (r.project_count) parts.push(`${r.project_count} proj`);
        if (r.done_count && (tagsIncludeDone || (!r.open_count && !r.project_count))) {
          parts.push(`${r.done_count} done`);
        }
        const meta = parts.length ? parts.join(" · ") : "0 uses";
        const tagEsc = escapeHtml(r.tag);
        const doneOnly = !r.open_count && !r.project_count && r.done_count > 0;
        return `
          <div class="card">
            <div class="card-main" style="cursor:pointer;" data-action="filter-by-tag-manager" data-tag="${tagEsc}" data-done-only="${doneOnly ? "true" : "false"}">
              <div class="card-title">#${tagEsc}</div>
              <div class="meta-row">
                <span class="pill${r.count === 1 ? " badge-warn" : ""}">${escapeHtml(meta)}</span>
              </div>
            </div>
            <div style="display:flex;gap:6px;flex-shrink:0;">
              <button type="button" class="mini-btn" data-action="rename-tag" data-tag="${tagEsc}">Rename</button>
              <button type="button" class="mini-btn" style="color:var(--danger);" data-action="delete-tag" data-tag="${tagEsc}" data-total="${r.open_count + r.done_count + r.project_count}" aria-label="Delete #${tagEsc}">×</button>
            </div>
          </div>
        `;
      })
      .join("");
  } catch (rawErr) {
    const err = rawErr as Error;
    box.innerHTML = `<div class="empty">Could not load tags: ${escapeHtml(err.message)}</div>`;
  }
}

export function filterByTagFromManager(tag: string, doneOnly = false): void {
  const clean = normalizeTagSlug(tag);
  if (!clean) return;
  closeTagsSheet();
  app.filterState = defaultFilterState();
  app.filterState.open = true;
  app.filterState.tags = [clean];
  if (doneOnly) {
    app.filterState.includeDone = true;
  }
  const inp = maybeInputEl("filter-input");
  if (inp) inp.value = "";
  syncTabHighlights();
  render();
  pushNavState();
  const sa = maybeById("scroll-area");
  if (sa) sa.scrollTop = 0;
}

export async function renameTagFromUI(oldTag: string): Promise<void> {
  const input = window.prompt(`Rename or merge #${oldTag} to:`, oldTag);
  if (input === null) return;
  const trimmed = input.trim().replace(/^#+/, "");
  if (!trimmed) return;
  try {
    const res = await api<{
      old_tag: string;
      new_tag: string;
      updated_tasks: number;
      updated_projects: number;
      merged: boolean;
    }>(`/api/tags/${encodeURIComponent(oldTag)}`, {
      method: "PATCH",
      body: JSON.stringify({ new_tag: trimmed, actor: app.activeUser }),
    });
    const verb = res.merged ? "Merged" : "Renamed";
    const total = res.updated_tasks + res.updated_projects;
    toast(`${verb} #${res.old_tag} → #${res.new_tag} (${total} item${total === 1 ? "" : "s"})`);
    if (app.filterState.tags.includes(res.old_tag)) {
      app.filterState.tags = Array.from(
        new Set(app.filterState.tags.map((t) => (t === res.old_tag ? res.new_tag : t)))
      );
    }
    await refresh();
    await loadTagsSheet();
  } catch (rawErr) {
    const err = rawErr as Error;
    toast(`Error: ${err.message}`);
  }
}

export async function deleteTagFromUI(tag: string, totalCount: number): Promise<void> {
  const ok = window.confirm(
    `Remove #${tag} from all ${totalCount || "matching"} non-deleted item${totalCount === 1 ? "" : "s"}?`
  );
  if (!ok) return;
  try {
    const res = await api<{ tag: string; updated_tasks: number; updated_projects: number }>(
      `/api/tags/${encodeURIComponent(tag)}?actor=${encodeURIComponent(app.activeUser)}`,
      { method: "DELETE" }
    );
    const total = res.updated_tasks + res.updated_projects;
    toast(`Removed #${res.tag} from ${total} item${total === 1 ? "" : "s"}`);
    app.filterState.tags = app.filterState.tags.filter((t) => t !== res.tag);
    await refresh();
    await loadTagsSheet();
  } catch (rawErr) {
    const err = rawErr as Error;
    toast(`Error: ${err.message}`);
  }
}

function formatTrashDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? String(iso).slice(0, 10)
    : d.toLocaleDateString([], { month: "short", day: "numeric" });
}

export async function loadTrashSheet(): Promise<void> {
  const box = byId("trash-content");
  const emptyBtn = maybeById("empty-trash-btn");
  box.innerHTML = `<div class="empty">Loading Trash...</div>`;
  try {
    const data = await api<{ projects?: Project[]; tasks?: Task[] }>("/api/trash");
    const projects = data.projects || [];
    const tasks = data.tasks || [];
    const total = projects.length + tasks.length;
    if (emptyBtn) emptyBtn.style.display = total > 0 ? "inline-flex" : "none";
    if (total === 0) {
      box.innerHTML = `<div class="empty">Trash is empty.</div>`;
      return;
    }
    const parts: string[] = [];
    if (projects.length) {
      parts.push(`<div class="section-title">Trashed Projects (${projects.length})</div>`);
      for (const p of projects) {
        const when = formatTrashDate(p.deleted_at);
        parts.push(`
          <div class="card">
            <div class="card-main">
              <div class="card-title">${escapeHtml(p.title)}${idTag(p.id)}</div>
              <div class="meta-row">
                <span class="pill">${escapeHtml(p.scope)}</span>
                ${when ? `<span class="pill">Deleted ${escapeHtml(when)}</span>` : ""}
              </div>
            </div>
            <div style="display:flex;gap:6px;flex-shrink:0;">
              <button type="button" class="mini-btn" data-action="restore-from-trash" data-kind="project" data-id="${escapeHtml(p.id)}">Restore</button>
              <button type="button" class="mini-btn" style="color:var(--danger);" data-action="purge-from-trash" data-kind="project" data-id="${escapeHtml(p.id)}" aria-label="Delete forever">×</button>
            </div>
          </div>
        `);
      }
    }
    if (tasks.length) {
      parts.push(`<div class="section-title">Trashed Tasks (${tasks.length})</div>`);
      for (const t of tasks) {
        const when = formatTrashDate(t.deleted_at);
        parts.push(`
          <div class="card">
            <div class="card-main">
              <div class="card-title">${escapeHtml(t.title)}${idTag(t.id)}</div>
              <div class="meta-row">
                <span class="pill">${escapeHtml(t.scope)}</span>
                ${t.project_title ? `<span class="pill">${escapeHtml(t.project_title)}</span>` : ""}
                ${when ? `<span class="pill">Deleted ${escapeHtml(when)}</span>` : ""}
              </div>
            </div>
            <div style="display:flex;gap:6px;flex-shrink:0;">
              <button type="button" class="mini-btn" data-action="restore-from-trash" data-kind="task" data-id="${escapeHtml(t.id)}">Restore</button>
              <button type="button" class="mini-btn" style="color:var(--danger);" data-action="purge-from-trash" data-kind="task" data-id="${escapeHtml(t.id)}" aria-label="Delete forever">×</button>
            </div>
          </div>
        `);
      }
    }
    box.innerHTML = parts.join("");
  } catch (rawErr) {
    const err = rawErr as Error;
    box.innerHTML = `<div class="empty">Could not load Trash: ${escapeHtml(err.message)}</div>`;
  }
}

export async function restoreFromTrash(kind: "project" | "task", id: string): Promise<void> {
  try {
    if (kind === "project") {
      await api(`/api/projects/${encodeURIComponent(id)}/restore?actor=${encodeURIComponent(app.activeUser)}`, {
        method: "POST",
      });
    } else {
      await api(`/api/tasks/${encodeURIComponent(id)}/restore`, {
        method: "POST",
        body: JSON.stringify({ actor: app.activeUser }),
      });
    }
    toast(kind === "project" ? "Project restored" : "Task restored");
    await loadTrashSheet();
    refresh();
  } catch (rawErr) {
    const err = rawErr as Error;
    toast(`Error restoring: ${err.message}`);
  }
}

export async function purgeFromTrash(kind: "project" | "task", id: string): Promise<void> {
  if (!confirm("Permanently delete this item? This cannot be undone.")) return;
  try {
    if (kind === "project") {
      await api(
        `/api/projects/${encodeURIComponent(id)}?delete_tasks=true&permanent=true&actor=${encodeURIComponent(app.activeUser)}`,
        {
          method: "DELETE",
        }
      );
    } else {
      await api(`/api/tasks/${encodeURIComponent(id)}?permanent=true&actor=${encodeURIComponent(app.activeUser)}`, {
        method: "DELETE",
      });
    }
    toast("Permanently deleted");
    await loadTrashSheet();
  } catch (rawErr) {
    const err = rawErr as Error;
    toast(`Error deleting: ${err.message}`);
  }
}

export async function emptyTrashFromUI(): Promise<void> {
  if (!confirm("Permanently delete everything in Trash? This cannot be undone.")) return;
  try {
    await api("/api/trash/empty", {
      method: "POST",
      body: JSON.stringify({ actor: app.activeUser }),
    });
    toast("Trash emptied");
    await loadTrashSheet();
  } catch (rawErr) {
    const err = rawErr as Error;
    toast(`Error emptying Trash: ${err.message}`);
  }
}

export function setTab(tab: ActiveTab): void {
  app.filterState = defaultFilterState();
  const inp = maybeInputEl("filter-input");
  if (inp) inp.value = "";
  app.activeTab = tab;
  syncTabHighlights();
  render();
  pushNavState();
  const scrollArea = maybeById("scroll-area");
  if (scrollArea) scrollArea.scrollTop = 0;
  const stale =
    !app.stateCache.lastSyncedAt || Date.now() - new Date(app.stateCache.lastSyncedAt).getTime() > 30000;
  if (!app.isOffline && stale) refresh();
}

export function applyCompactMode(): void {
  document.body.classList.toggle("compact", app.compactMode);
  const det = maybeById("density-detailed");
  const cmp = maybeById("density-compact");
  if (det) det.classList.toggle("active", !app.compactMode);
  if (cmp) cmp.classList.toggle("active", app.compactMode);
}

export function setCompactMode(flag: boolean): void {
  app.compactMode = !!flag;
  localStorage.setItem("hh_compact_mode", app.compactMode ? "true" : "false");
  applyCompactMode();
}

const VALID_THEMES = new Set(["linen", "sage", "plum", "classic"]);
const VALID_MODES = new Set(["auto", "light", "dark"]);

function updateThemeColorMeta(): void {
  const meta = maybeById("meta-theme-color");
  if (!meta) return;
  const bg = getComputedStyle(document.body).getPropertyValue("--bg").trim();
  if (bg) meta.setAttribute("content", bg);
}

export function applyMode(): void {
  const m = VALID_MODES.has(app.mode) ? app.mode : "auto";
  app.mode = m;
  const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  const dark = m === "dark" || (m === "auto" && prefersDark);
  document.documentElement.setAttribute("data-mode", dark ? "dark" : "light");
  for (const name of VALID_MODES) {
    maybeById(`mode-${name}`)?.classList.toggle("active", name === m);
  }
  updateThemeColorMeta();
}

export function setMode(name: string): void {
  app.mode = VALID_MODES.has(name) ? name : "auto";
  localStorage.setItem("hh_mode", app.mode);
  applyMode();
}

export function applyTheme(): void {
  const t = VALID_THEMES.has(app.theme) ? app.theme : "linen";
  app.theme = t;
  if (t === "linen") {
    document.body.removeAttribute("data-theme");
  } else {
    document.body.setAttribute("data-theme", t);
  }
  for (const name of VALID_THEMES) {
    maybeById(`theme-${name}`)?.classList.toggle("active", name === t);
  }
  updateThemeColorMeta();
}

export function setTheme(name: string): void {
  app.theme = VALID_THEMES.has(name) ? name : "linen";
  localStorage.setItem("hh_theme", app.theme);
  applyTheme();
}

export function applyShowIds(): void {
  document.body.classList.toggle("show-ids", app.showIds);
  const cb = maybeInputEl("dev-show-ids");
  if (cb) cb.checked = app.showIds;
}

export function setShowIds(flag: boolean): void {
  app.showIds = !!flag;
  localStorage.setItem("hh_show_ids", app.showIds ? "true" : "false");
  applyShowIds();
}

const inFlightCompletions = new Set<string>();

export async function completeTask(taskId: string, btnEl: HTMLElement | null = null): Promise<void> {
  if (inFlightCompletions.has(taskId)) return;
  const existing =
    (app.stateCache.nextActions || []).find((t) => t.id === taskId) ||
    (app.stateCache.allTasks || []).find((t) => t.id === taskId);
  const payload: Record<string, unknown> = { actor: app.activeUser };
  if (existing && existing.recurrence) {
    payload.expected_due_at = existing.due_at || null;
  }
  if (app.isOffline) {
    enqueueAction({ kind: "complete_task", taskId, payload });
    toast("Saved offline — will mark done when reconnected");
    render();
    return;
  }
  inFlightCompletions.add(taskId);
  if (btnEl) {
    btnEl.classList.add("is-done");
    btnEl.setAttribute("aria-pressed", "true");
  }
  try {
    const res = await api<CompleteTaskResult>(`/api/tasks/${encodeURIComponent(taskId)}/complete`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    const unblocked = (res.newly_unblocked || []).length;
    const nxt = res.next_occurrence;
    const undoOpts = res.already_rolled
      ? null
      : { actionLabel: "Undo", duration: 4500, onAction: () => reopenTask(taskId) };
    if (res.already_rolled) {
      toast(nxt && nxt.due_at ? `Already completed (next: ${nxt.due_at})` : "Already completed");
    } else if (res.rearmed_email_count && unblocked) {
      toast(`Re-armed — waiting for next email · Unblocked ${unblocked}`, undoOpts);
    } else if (res.rearmed_email_count) {
      toast("Re-armed — waiting for next email", undoOpts);
    } else if (nxt && unblocked) {
      toast(`Done! Next: ${nxt.due_at} · Unblocked ${unblocked}`, undoOpts);
    } else if (res.project_rolled_in_place) {
      toast("Done! Repeating project rolled forward", undoOpts);
    } else if (res.project_completed) {
      toast("Done! Repeating project reached its end date", undoOpts);
    } else if (nxt && nxt.due_at) {
      toast(`Done! Next occurrence: ${nxt.due_at}`, undoOpts);
    } else if (unblocked) {
      toast(`Done! Unblocked ${unblocked} task(s)`, undoOpts);
    } else {
      toast("Marked done", undoOpts);
    }
    refresh();
    if (
      existing &&
      existing.project_id &&
      !res.already_rolled &&
      !res.rolled_in_place &&
      !res.project_rolled_in_place &&
      !res.project_completed &&
      !res.next_occurrence
    ) {
      const proj = (app.stateCache.projects || []).find((p) => p.id === existing.project_id);
      if (proj && proj.status === "active" && !proj._queued) {
        const hasOtherOpen =
          (app.stateCache.allTasks || []).some(
            (t) =>
              t.project_id === proj.id &&
              t.id !== taskId &&
              (t.status === "todo" || t.status === "in_progress")
          ) || (res.newly_unblocked || []).some((t) => t.project_id === proj.id);
        if (!hasOtherOpen) {
          const doneCount =
            (app.stateCache.allTasks || []).filter(
              (t) => t.project_id === proj.id && t.id !== taskId && t.status === "done"
            ).length + 1;
          openProjectEmptyPrompt(proj, doneCount);
        }
      }
    }
  } catch (rawErr) {
    const err = rawErr as ApiError;
    if (isConnectivityError(err)) {
      setOffline(true);
      enqueueAction({ kind: "complete_task", taskId, payload });
      toast("Saved offline — will mark done when reconnected");
      render();
    } else {
      if (btnEl) {
        btnEl.classList.remove("is-done");
        btnEl.setAttribute("aria-pressed", "false");
      }
      toast(`Error: ${err.message}`);
    }
  } finally {
    inFlightCompletions.delete(taskId);
  }
}

let quickAddTagCandidates: string[] = [];
let quickAddTagActiveIdx = -1;

function parseQuickAddInput(raw: string): { title: string; tags: string[] } {
  const titleParts: string[] = [];
  const tags: string[] = [];
  for (const tok of String(raw || "")
    .trim()
    .split(/\s+/)) {
    if (!tok) continue;
    if (tok.startsWith("#")) {
      const slug = normalizeTagSlug(tok);
      if (slug) {
        if (!tags.includes(slug)) tags.push(slug);
        continue;
      }
    }
    titleParts.push(tok);
  }
  return { title: titleParts.join(" "), tags };
}

function getActiveQuickAddHashToken(
  inp: HTMLInputElement
): { start: number; end: number; token: string; query: string } | null {
  const val = inp.value || "";
  const pos = typeof inp.selectionStart === "number" ? inp.selectionStart : val.length;
  const before = val.slice(0, pos);
  const m = /(?:^|\s)(#[^\s]*)$/.exec(before);
  if (!m) return null;
  const token = m[1];
  return {
    start: pos - token.length,
    end: pos,
    token,
    query: normalizeTagSlug(token),
  };
}

function collectQuickAddTagCandidates(projectId: string, query: string, alreadyTags: string[]): string[] {
  const seen = new Set(alreadyTags || []);
  const ordered: string[] = [];
  const projTasks = projectId ? (app.stateCache.allTasks || []).filter((t) => t.project_id === projectId) : [];
  for (const entry of collectTagsFromTasks(projTasks)) {
    if (!seen.has(entry.tag)) {
      seen.add(entry.tag);
      ordered.push(entry.tag);
    }
  }
  for (const entry of collectKnownTags()) {
    if (!seen.has(entry.tag)) {
      seen.add(entry.tag);
      ordered.push(entry.tag);
    }
  }
  if (!query) return ordered.slice(0, 10);
  const prefixMatches = ordered.filter((tag) => tag.startsWith(query));
  const substrMatches = ordered.filter((tag) => !tag.startsWith(query) && tag.includes(query));
  return [...prefixMatches, ...substrMatches].slice(0, 10);
}

export function hideQuickAddTagPicker(): void {
  const picker = maybeById("quick-add-tag-picker");
  quickAddTagCandidates = [];
  quickAddTagActiveIdx = -1;
  if (picker) {
    picker.classList.remove("open");
    picker.innerHTML = "";
  }
}

function updateQuickAddTagPickerHighlight(): void {
  const picker = maybeById("quick-add-tag-picker");
  if (!picker) return;
  const btns = picker.querySelectorAll(".tag-sug-btn");
  btns.forEach((btn, idx) => {
    btn.classList.toggle("active", idx === quickAddTagActiveIdx);
  });
}

export function renderQuickAddTagPicker(): void {
  const form = maybeById("inline-quick-add-form");
  const inp = maybeInputEl("inline-quick-add");
  const picker = maybeById("quick-add-tag-picker");
  if (!form || !inp || !picker) return;
  const active = getActiveQuickAddHashToken(inp);
  if (!active) {
    hideQuickAddTagPicker();
    return;
  }
  const otherText = inp.value.slice(0, active.start) + " " + inp.value.slice(active.end);
  const alreadyTags = parseQuickAddInput(otherText).tags;
  const candidates = collectQuickAddTagCandidates(form.dataset.projectId || "", active.query, alreadyTags);
  if (!candidates.length) {
    hideQuickAddTagPicker();
    return;
  }
  quickAddTagCandidates = candidates;
  if (quickAddTagActiveIdx >= candidates.length) quickAddTagActiveIdx = -1;
  picker.innerHTML =
    `<span style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--muted);margin-right:2px;">Tags</span>` +
    candidates
      .map(
        (tag, idx) =>
          `<button type="button" class="tag-sug-btn${idx === quickAddTagActiveIdx ? " active" : ""}" role="option" data-mousedown-action="prevent" data-action="apply-quick-add-tag" data-tag="${escapeHtml(tag)}">#${escapeHtml(tag)}</button>`
      )
      .join("");
  picker.classList.add("open");
}

export function applyQuickAddTagSuggestion(slug: string): void {
  const inp = maybeInputEl("inline-quick-add");
  if (!inp) return;
  const active = getActiveQuickAddHashToken(inp);
  if (!active) {
    hideQuickAddTagPicker();
    return;
  }
  const val = inp.value || "";
  const before = val.slice(0, active.start);
  const after = val.slice(active.end);
  const needsSpace = !after || !/^\s/.test(after);
  const inserted = `#${slug}${needsSpace ? " " : ""}`;
  inp.value = before + inserted + after;
  const nextPos = before.length + inserted.length;
  inp.focus();
  if (typeof inp.setSelectionRange === "function") {
    inp.setSelectionRange(nextPos, nextPos);
  }
  hideQuickAddTagPicker();
}

export function handleQuickAddKeydown(e: KeyboardEvent): void {
  const picker = maybeById("quick-add-tag-picker");
  const open = Boolean(picker && picker.classList.contains("open") && quickAddTagCandidates.length);
  if (!open) return;
  if (e.key === "ArrowDown") {
    e.preventDefault();
    quickAddTagActiveIdx = (quickAddTagActiveIdx + 1) % quickAddTagCandidates.length;
    updateQuickAddTagPickerHighlight();
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    quickAddTagActiveIdx =
      quickAddTagActiveIdx <= 0 ? quickAddTagCandidates.length - 1 : quickAddTagActiveIdx - 1;
    updateQuickAddTagPickerHighlight();
  } else if (e.key === "Tab") {
    e.preventDefault();
    const pick = quickAddTagCandidates[quickAddTagActiveIdx >= 0 ? quickAddTagActiveIdx : 0];
    if (pick) applyQuickAddTagSuggestion(pick);
  } else if (e.key === "Enter" && quickAddTagActiveIdx >= 0) {
    e.preventDefault();
    const pick = quickAddTagCandidates[quickAddTagActiveIdx];
    if (pick) applyQuickAddTagSuggestion(pick);
  } else if (e.key === "Escape") {
    e.preventDefault();
    hideQuickAddTagPicker();
  }
}

export function syncInlineQuickAdd(proj: Project | null): void {
  const form = maybeById("inline-quick-add-form");
  const inp = maybeInputEl("inline-quick-add");
  if (!form || !inp) return;
  const activeTags = app.filterState.tags;
  if (proj && !app.filterState.includeDone && !app.filterState.blockedOnly && !proj._queued) {
    const prevProjId = form.dataset.projectId || "";
    form.dataset.projectId = proj.id;
    const tagHint = activeTags.length ? ` ${activeTags.map((t) => `#${t}`).join(" ")}` : "";
    inp.placeholder = `+ Add ${proj.status === "list" ? "item" : "task"} to ${proj.title}${tagHint} (#tag)...`;
    if (prevProjId !== proj.id) {
      inp.value = "";
      hideQuickAddTagPicker();
    }
    form.style.display = "";
  } else if (
    !proj &&
    activeTags.length > 0 &&
    !app.filterState.includeDone &&
    !app.filterState.blockedOnly
  ) {
    const prevProjId = form.dataset.projectId || "";
    form.dataset.projectId = "";
    const tagHint = activeTags.map((t) => `#${t}`).join(" ");
    inp.placeholder = `+ Add task with ${tagHint}...`;
    if (prevProjId) {
      inp.value = "";
      hideQuickAddTagPicker();
    }
    form.style.display = "";
  } else {
    form.style.display = "none";
    form.dataset.projectId = "";
    hideQuickAddTagPicker();
  }
}

export async function submitInlineQuickAdd(): Promise<void> {
  const form = maybeById("inline-quick-add-form");
  const inp = maybeInputEl("inline-quick-add");
  if (!form || !inp) return;
  const projectId = form.dataset.projectId || "";
  if (!projectId && !app.filterState.tags.length) return;
  const parsed = parseQuickAddInput(inp.value);
  const title = parsed.title;
  if (!title) {
    if (parsed.tags.length) toast("Enter a title in addition to #tags");
    inp.focus();
    return;
  }
  const scope = projectId ? defaultScopeForProject(projectId) : app.activeUser || "Shared";
  const tags = Array.from(new Set([...app.filterState.tags, ...parsed.tags]));
  const payload = buildTaskCreatePayload({
    title,
    projectId: projectId || null,
    scope,
    priority: projectId ? "inherit" : "medium",
    tags: tags.length ? tags : undefined,
    actor: app.activeUser,
  });
  const savedInputText = inp.value;
  inp.value = "";
  hideQuickAddTagPicker();
  inp.focus();
  if (app.isOffline) {
    enqueueAction({ kind: "create_task", payload });
    toast("Queued offline — will sync when reconnected");
    render();
    return;
  }
  try {
    await api("/api/tasks", { method: "POST", body: JSON.stringify(payload) });
    const tagNote = parsed.tags.length ? ` (${parsed.tags.map((t) => `#${t}`).join(" ")})` : "";
    toast(`Added "${title}"${tagNote}`);
    await refresh();
  } catch (rawErr) {
    const err = rawErr as ApiError;
    if (isConnectivityError(err)) {
      setOffline(true);
      enqueueAction({ kind: "create_task", payload });
      toast("Queued offline — will sync when reconnected");
      render();
    } else {
      if (!inp.value) inp.value = savedInputText;
      toast(`Error: ${err.message}`);
    }
  }
}

export async function reopenTask(taskId: string, btnEl: HTMLElement | null = null): Promise<void> {
  const payload = { actor: app.activeUser };
  if (btnEl) {
    btnEl.classList.remove("is-done");
    btnEl.setAttribute("aria-pressed", "false");
  }
  try {
    const res = await api<ReopenTaskResult>(`/api/tasks/${encodeURIComponent(taskId)}/reopen`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    const removed = (res.removed_spawned_task_ids || []).length;
    if (res.rolled_back) {
      toast("Undid last completion — restored previous dates");
    } else {
      toast(removed ? "Reopened (removed next scheduled repeat)" : "Task reopened");
    }
    refresh();
  } catch (rawErr) {
    const err = rawErr as ApiError;
    if (isConnectivityError(err)) {
      setOffline(true);
      enqueueAction({ kind: "reopen_task", taskId, payload });
      toast("Saved offline — will reopen when reconnected");
      render();
    } else {
      if (btnEl) {
        btnEl.classList.add("is-done");
        btnEl.setAttribute("aria-pressed", "true");
      }
      toast(`Error: ${err.message}`);
    }
  }
}

export async function clearBlocker(depId: string): Promise<void> {
  const payload = buildDependencyResolvePayload({ status: "satisfied", satisfiedBy: app.activeUser });
  try {
    const res = await api<{ task_now_actionable?: boolean }>(
      `/api/dependencies/${encodeURIComponent(depId)}/resolve`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    );
    toast(res.task_now_actionable ? "Blocker cleared — task is now Next Action!" : "Blocker cleared");
    refresh();
  } catch (rawErr) {
    const err = rawErr as ApiError;
    if (isConnectivityError(err)) {
      setOffline(true);
      enqueueAction({ kind: "resolve_dep", depId, payload });
      toast("Saved offline — will clear blocker when reconnected");
      render();
    } else {
      toast(`Error: ${err.message}`);
    }
  }
}

export async function moveProject(projectId: string, newScope: string): Promise<void> {
  const payload = buildProjectMovePayload({ newScope, cascadeTasks: "none", actor: app.activeUser });
  try {
    await api(`/api/projects/${encodeURIComponent(projectId)}/move`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    toast(`Moved project to ${newScope}`);
    refresh();
  } catch (rawErr) {
    const err = rawErr as ApiError;
    if (isConnectivityError(err)) {
      setOffline(true);
      enqueueAction({ kind: "move_project", projectId, payload });
      toast("Saved offline — will move project when reconnected");
      render();
    } else {
      toast(`Error: ${err.message}`);
    }
  }
}

export function handleProjectStatusChange(
  projectId: string,
  newStatus: string,
  selectEl: HTMLSelectElement | null
): void {
  if (newStatus === "completed") {
    const openCount = (app.stateCache.allTasks || []).filter(
      (t) =>
        t.project_id === projectId &&
        (t.status === "todo" || t.status === "in_progress" || t.status === "on_hold")
    ).length;
    if (openCount > 0) {
      const proj = (app.stateCache.projects || []).find((p) => p.id === projectId);
      detailState.pendingConfirmAction = {
        type: "complete_project",
        projectId,
        selectEl,
        prevStatus: proj ? proj.status : "active",
      };
      const titleEl = byId("confirm-title");
      titleEl.textContent = "Complete Project?";
      titleEl.style.color = "var(--text)";
      byId("confirm-message").textContent =
        `"${proj ? proj.title : projectId}" still has ${openCount} open task(s).`;
      const cascadeWrap = byId("confirm-cascade-wrap");
      const cascadeBox = inputEl("confirm-cascade");
      cascadeBox.checked = false;
      if (cascadeWrap.lastChild) {
        cascadeWrap.lastChild.textContent = ` Also mark its ${openCount} open task(s) Done`;
      }
      cascadeWrap.style.display = "flex";
      const btn = document.querySelector<HTMLButtonElement>("#confirm-modal .danger-solid-btn");
      if (btn) {
        btn.textContent = "Complete Project";
        btn.style.background = "var(--accent)";
      }
      byId("confirm-modal").classList.add("open");
      return;
    }
  }
  updateProjectField(projectId, { status: newStatus });
}

export async function updateProjectField(projectId: string, fields: Record<string, unknown>): Promise<void> {
  const payload = { ...fields, actor: app.activeUser };
  try {
    await api(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    toast("Project updated");
    refresh();
  } catch (rawErr) {
    const err = rawErr as ApiError;
    if (isConnectivityError(err)) {
      setOffline(true);
      enqueueAction({ kind: "update_project", projectId, payload });
      toast("Saved offline — will update project when reconnected");
      render();
    } else {
      toast(`Error: ${err.message}`);
    }
  }
}

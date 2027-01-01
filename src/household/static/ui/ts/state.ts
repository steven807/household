/** Application state store, household config, chat history, and toast helpers. */

import { api } from "./api";
import { maybeById, maybeSelectEl } from "./dom";
import { escapeHtml, renderMarkdown } from "./format";
import { render } from "./render";
import { updateConnectionUI } from "./sync";
import type {
  ActiveTab,
  AgentOutboxItem,
  AgentStatus,
  ApiError,
  ChatMessage,
  FilterState,
  HouseholdConfig,
  HouseholdFeatures,
  OutboxItem,
  PlaceConfig,
  PresenceEntry,
  StateCache,
  Task,
  ToastOptions,
} from "./types";

export const CACHE_KEY = "hh_cache_v1";
export const OUTBOX_KEY = "hh_outbox_v1";
export const AGENT_OUTBOX_KEY = "hh_agent_outbox_v1";
export const CONFIG_KEY = "hh_config_v1";
export const PLACE_SHOW_ALL_KEY = "hh_place_show_all_v1";
export const PERSONAL_ONLY_KEY = "hh_personal_only_v1";

export function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function defaultFilterState(): FilterState {
  return {
    open: false,
    projectId: null,
    noProject: false,
    tags: [],
    query: "",
    includeDone: false,
    blockedOnly: false,
    upcoming: false,
    showLater: false,
    scope: null,
  };
}

const initialConfig = loadJson<HouseholdConfig>(CONFIG_KEY, {
  members: [],
  shared_scope: "Shared",
  scopes: ["Shared"],
  admin: "",
});

let initialOutbox = loadJson<OutboxItem[]>(OUTBOX_KEY, []);
let initialAgentOutbox = loadJson<AgentOutboxItem[]>(AGENT_OUTBOX_KEY, []);

// One-time migration: move any legacy agent_message entries out of the task outbox
if (initialOutbox.some((item) => item && item.kind === "agent_message")) {
  const legacyAgent = initialOutbox.filter(
    (item): item is OutboxItem & { kind: "agent_message" } => Boolean(item && item.kind === "agent_message")
  );
  initialOutbox = initialOutbox.filter((item) => !item || item.kind !== "agent_message");
  initialAgentOutbox = [...initialAgentOutbox, ...(legacyAgent as unknown as AgentOutboxItem[])];
  try {
    localStorage.setItem(OUTBOX_KEY, JSON.stringify(initialOutbox));
    localStorage.setItem(AGENT_OUTBOX_KEY, JSON.stringify(initialAgentOutbox));
  } catch {
    // ignore storage quota errors
  }
}

export const app = {
  householdConfig: initialConfig,
  activeUser:
    localStorage.getItem("hh_active_user") ||
    (Array.isArray(initialConfig.members) && initialConfig.members[0]) ||
    "",
  activeTab: "next" as ActiveTab,
  compactMode: localStorage.getItem("hh_compact_mode") === "true",
  nextGroupByProject: localStorage.getItem("hh_next_group") === "project",
  showIds: localStorage.getItem("hh_show_ids") === "true",
  placeShowAll: localStorage.getItem(PLACE_SHOW_ALL_KEY) === "true",
  personalOnly: localStorage.getItem(PERSONAL_ONLY_KEY) === "true",
  theme: localStorage.getItem("hh_theme") || "linen",
  mode: localStorage.getItem("hh_mode") || "auto",
  filterState: defaultFilterState(),
  isOffline: false,
  isSyncing: false,
  isAgentSyncing: false,
  agentStatus: "ok" as AgentStatus,
  agentLastError: "",
  stateCache: loadStateCache(),
  outbox: initialOutbox,
  agentOutbox: initialAgentOutbox,
  chatHistory: loadJson<Record<string, ChatMessage[]>>("hh_chat_v1", {}),
};

export function getConfiguredMembers(): string[] {
  return Array.isArray(app.householdConfig.members) ? app.householdConfig.members : [];
}

export function getConfiguredScopes(): string[] {
  return Array.isArray(app.householdConfig.scopes) && app.householdConfig.scopes.length
    ? app.householdConfig.scopes
    : [...getConfiguredMembers(), "Shared"];
}

export function getSharedScopeName(): string {
  return "Shared";
}

export function getConfiguredPlaces(): PlaceConfig[] {
  const raw = app.householdConfig.places;
  if (Array.isArray(raw) && raw.length) {
    return raw;
  }
  return [{ slug: "home", label: "Home" }];
}

export function placeLabel(slug: string | null | undefined): string {
  if (!slug) return "Anywhere";
  const match = getConfiguredPlaces().find((p) => p.slug === slug);
  return match ? match.label : slug.charAt(0).toUpperCase() + slug.slice(1).replace(/-/g, " ");
}

export function getViewerPresence(placeSlug: string): PresenceEntry | null {
  const rows = app.stateCache.presence || [];
  const viewer = (app.activeUser || "").toLowerCase();
  return (
    rows.find((r) => r.member.toLowerCase() === viewer && r.place === placeSlug) || null
  );
}

export function scopeOptionsHtml(selectedScope: string): string {
  const scopes = getConfiguredScopes().slice();
  if (selectedScope && !scopes.some((s) => s.toLowerCase() === selectedScope.toLowerCase())) {
    scopes.push(selectedScope);
  }
  return scopes
    .map(
      (s) =>
        `<option value="${escapeHtml(s)}" ${
          selectedScope && s.toLowerCase() === selectedScope.toLowerCase() ? "selected" : ""
        }>${escapeHtml(s)}</option>`
    )
    .join("");
}

export function isFeatureEnabled(name: keyof HouseholdFeatures): boolean {
  const feats = app.householdConfig && app.householdConfig.features;
  if (!feats || typeof feats[name] !== "boolean") return true;
  return feats[name] !== false;
}

export function applyFeatureFlags(): void {
  const agentOn = isFeatureEnabled("agent");
  const gmailOn = isFeatureEnabled("gmail");
  const presenceOn = isFeatureEnabled("presence");
  const pushOn = isFeatureEnabled("push");

  const setVisible = (id: string, show: boolean): void => {
    const el = maybeById(id);
    if (el) el.style.display = show ? "" : "none";
  };

  setVisible("chat-btn", agentOn);
  setVisible("b-email-ask-agent-btn", agentOn && gmailOn);

  const emailBlockerTab = document.querySelector<HTMLButtonElement>('#b-type-seg .detail-tab[data-btype="email"]');
  if (emailBlockerTab) emailBlockerTab.style.display = gmailOn ? "" : "none";
  const bTypeSeg = maybeById("b-type-seg");
  if (bTypeSeg) bTypeSeg.style.gridTemplateColumns = gmailOn ? "repeat(3, 1fr)" : "repeat(2, 1fr)";
  if (!gmailOn) {
    setVisible("b-email-wrap", false);
    const bTypeInp = maybeById("b-type") as HTMLInputElement | null;
    if (bTypeInp && bTypeInp.value === "email") {
      bTypeInp.value = "task";
      setVisible("b-task-wrap", true);
      document.querySelectorAll<HTMLButtonElement>("#b-type-seg .detail-tab").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.btype === "task");
      });
    }
    const testRes = maybeById("b-email-test-result");
    if (testRes) testRes.style.display = "none";
  }

  setVisible("prefs-places-group", presenceOn);
  setVisible("dp-place-wrap", presenceOn);
  setVisible("d-place-wrap", presenceOn);

  setVisible("d-remind-wrap", pushOn);
  const alertsTab = document.querySelector<HTMLButtonElement>('.prefs-tabs .detail-tab[data-ptab="alerts"]');
  if (alertsTab) alertsTab.style.display = pushOn ? "" : "none";
  const prefsTabs = document.querySelector<HTMLElement>(".prefs-tabs");
  if (prefsTabs) prefsTabs.style.gridTemplateColumns = pushOn ? "repeat(4, 1fr)" : "repeat(3, 1fr)";
  if (!pushOn && alertsTab?.classList.contains("active")) {
    const generalTab = document.querySelector<HTMLButtonElement>('.prefs-tabs .detail-tab[data-ptab="general"]');
    if (generalTab) generalTab.click();
  }
}

export function applyHouseholdConfig(): void {
  applyFeatureFlags();
  const members = getConfiguredMembers();
  if (!members.length) return;
  const userField = maybeById("prefs-user-field");
  const userToggle = maybeById("prefs-user-toggle");
  if (userField) userField.style.display = members.length > 1 ? "" : "none";
  if (userToggle) {
    userToggle.innerHTML = members
      .map(
        (m) =>
          `<button type="button" data-action="set-active-user" data-member="${escapeHtml(m)}">${escapeHtml(m)}</button>`
      )
      .join("");
  }
  const dScope = maybeSelectEl("d-scope");
  if (dScope) {
    const cur = dScope.value;
    dScope.innerHTML = scopeOptionsHtml(cur || app.activeUser);
  }
  const dpScope = maybeSelectEl("dp-scope");
  if (dpScope) {
    const cur = dpScope.value;
    dpScope.innerHTML = scopeOptionsHtml(cur || app.activeUser);
  }
  if (!members.some((m) => m.toLowerCase() === (app.activeUser || "").toLowerCase())) {
    app.activeUser = members[0];
    localStorage.setItem("hh_active_user", app.activeUser);
  }
  document.querySelectorAll<HTMLButtonElement>("#prefs-user-toggle button").forEach((btn) => {
    btn.classList.toggle("active", (btn.dataset.member || "").toLowerCase() === app.activeUser.toLowerCase());
  });
  const hdrUser = maybeById("header-user-label");
  if (hdrUser) hdrUser.textContent = app.activeUser || "Household";
}

export async function loadHouseholdConfig(): Promise<void> {
  try {
    const cfg = await api<HouseholdConfig>("/api/config");
    if (cfg && Array.isArray(cfg.members) && cfg.members.length) {
      app.householdConfig = cfg;
      localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
      applyHouseholdConfig();
      render();
    }
  } catch {
    // ignore offline config fetch errors
  }
}

export function hasActiveFilter(): boolean {
  return Boolean(
    app.filterState.projectId ||
      app.filterState.noProject ||
      app.filterState.tags.length ||
      app.filterState.query.trim() ||
      app.filterState.upcoming ||
      app.filterState.blockedOnly ||
      app.filterState.includeDone ||
      app.filterState.scope
  );
}

export function saveChatHistory(): void {
  try {
    localStorage.setItem("hh_chat_v1", JSON.stringify(app.chatHistory));
  } catch {
    // ignore
  }
}

export function appendChatMessage(
  user: string,
  role: ChatMessage["role"],
  text: string,
  id?: string
): void {
  if (!app.chatHistory[user]) app.chatHistory[user] = [];
  const entry: ChatMessage = { role, text, ts: new Date().toISOString() };
  if (id) entry.id = id;
  app.chatHistory[user].push(entry);
  if (app.chatHistory[user].length > 60) app.chatHistory[user] = app.chatHistory[user].slice(-60);
  saveChatHistory();
  renderChatMessages();
}

export function renderChatMessages(): void {
  const box = maybeById("chat-messages");
  if (!box) return;
  const rawMsgs = app.chatHistory[app.activeUser] || [];
  const msgs = rawMsgs.filter(
    (m): m is ChatMessage => Boolean(m && typeof m === "object" && typeof m.role === "string" && typeof m.text === "string")
  );
  if (msgs.length !== rawMsgs.length) {
    app.chatHistory[app.activeUser] = msgs;
    saveChatHistory();
  }
  const label = maybeById("chat-session-label");
  if (label) label.textContent = `${app.activeUser}'s session`;
  if (!msgs.length) {
    box.innerHTML = `<div class="empty">Start a conversation with the Agent as ${escapeHtml(app.activeUser)}.<br/>Your session stays active even when you close this screen.</div>`;
    return;
  }
  box.innerHTML = msgs
    .map((m) => {
      if (m.role === "agent") {
        return `<div class="chat-bubble agent md-content">${renderMarkdown(m.text)}</div>`;
      }
      return `<div class="chat-bubble ${escapeHtml(m.role)}">${escapeHtml(m.text)}</div>`;
    })
    .join("");
  box.scrollTop = box.scrollHeight;
}

export function openChatSheet(): void {
  renderChatMessages();
  maybeById("chat-sheet")?.classList.add("open");
  const inp = maybeById<HTMLTextAreaElement>("chat-input");
  if (inp) inp.focus();
  setTimeout(() => {
    const box = maybeById("chat-messages");
    if (box) box.scrollTop = box.scrollHeight;
    if (inp) inp.focus();
  }, 30);
}

export function closeChatSheet(): void {
  maybeById("chat-sheet")?.classList.remove("open");
}

export async function clearChatDisplay(): Promise<void> {
  app.chatHistory[app.activeUser] = [];
  saveChatHistory();
  renderChatMessages();
  try {
    await api(
      "/api/agent/reset",
      {
        method: "POST",
        body: JSON.stringify({ sender: app.activeUser }),
      },
      15000
    );
    toast(`Cleared chat & reset ${app.activeUser}'s Agent session`);
  } catch (rawErr) {
    const err = rawErr as ApiError;
    if (err && err.isNetworkError) {
      toast("Cleared local chat (offline — session will reset when online)");
    } else {
      toast(`Cleared local chat (session reset warning: ${err?.message || "unknown error"})`);
    }
  }
}

export function deriveTaskLists(allTasks: Task[]): {
  nextActions: Task[];
  blockedTasks: Task[];
  completedTasks: Task[];
} {
  const nextActions = allTasks.filter((t) => t.is_actionable);
  const blockedTasks = allTasks.filter(
    (t) =>
      (t.status === "todo" || t.status === "in_progress") &&
      (t.project_id == null || t.project_status === "active") &&
      (t.blockers || []).length > 0
  );
  const completedTasks = allTasks
    .filter((t) => t.status === "done")
    .sort((a, b) => (b.completed_at || b.updated_at || "").localeCompare(a.completed_at || a.updated_at || ""));
  return { nextActions, blockedTasks, completedTasks };
}

function loadStateCache(): StateCache {
  const raw = loadJson<Partial<StateCache>>(CACHE_KEY, {});
  const allTasks = Array.isArray(raw.allTasks) ? raw.allTasks : [];
  const derived = deriveTaskLists(allTasks);
  return {
    projects: Array.isArray(raw.projects) ? raw.projects : [],
    allTasks,
    nextActions: derived.nextActions,
    blockedTasks: derived.blockedTasks,
    completedTasks: derived.completedTasks,
    presence: Array.isArray(raw.presence) ? raw.presence : [],
    gmailAuthErrors: Array.isArray(raw.gmailAuthErrors) ? raw.gmailAuthErrors : [],
    systemWarnings: Array.isArray(raw.systemWarnings) ? raw.systemWarnings : [],
    lastSyncedAt: typeof raw.lastSyncedAt === "string" ? raw.lastSyncedAt : null,
  };
}

export function saveCache(): void {
  try {
    localStorage.setItem(
      CACHE_KEY,
      JSON.stringify({
        projects: app.stateCache.projects,
        allTasks: app.stateCache.allTasks,
        presence: app.stateCache.presence,
        gmailAuthErrors: app.stateCache.gmailAuthErrors,
        systemWarnings: app.stateCache.systemWarnings,
        lastSyncedAt: app.stateCache.lastSyncedAt,
      })
    );
  } catch {
    // ignore
  }
}

export function saveOutbox(): void {
  try {
    localStorage.setItem(OUTBOX_KEY, JSON.stringify(app.outbox));
  } catch {
    // ignore
  }
  updateConnectionUI();
}

export function saveAgentOutbox(): void {
  try {
    localStorage.setItem(AGENT_OUTBOX_KEY, JSON.stringify(app.agentOutbox));
  } catch {
    // ignore
  }
  updateConnectionUI();
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
let toastActionHandler: (() => void) | null = null;

export function runToastAction(): void {
  const fn = toastActionHandler;
  toastActionHandler = null;
  const el = maybeById("toast");
  if (el) el.classList.remove("show", "has-action");
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  if (typeof fn === "function") fn();
}

export function toast(msg: string, opts: ToastOptions | null = null): void {
  const el = maybeById("toast");
  if (!el) return;
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  toastActionHandler = opts && typeof opts.onAction === "function" ? opts.onAction : null;
  if (opts && opts.actionLabel && toastActionHandler) {
    el.innerHTML = `<span>${escapeHtml(msg)}</span><button type="button" class="toast-action-btn" data-action="run-toast-action">${escapeHtml(opts.actionLabel)}</button>`;
    el.classList.add("has-action");
  } else {
    el.textContent = msg;
    el.classList.remove("has-action");
  }
  el.classList.add("show");
  const dur = (opts && opts.duration) || (toastActionHandler ? 4500 : 2800);
  toastTimer = setTimeout(() => {
    el.classList.remove("show", "has-action");
    toastActionHandler = null;
    toastTimer = null;
  }, dur);
}

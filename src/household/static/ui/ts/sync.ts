/** Connectivity status, HTTP API client, offline outbox queues, and optimistic view projection. */

import { closePrefsModal, refresh, syncAndRefresh } from "./actions";
import { connectLiveUpdates, disconnectLiveUpdates } from "./agent-live";
import { buttonEl, byId, inputEl, maybeById, maybeButtonEl, maybeInputEl, textareaEl } from "./dom";
import { app, appendChatMessage, loadHouseholdConfig, saveAgentOutbox, saveOutbox, toast } from "./state";
import type { AgentStatus, ApiError, OutboxItem, Project, Recurrence, Task, TaskMetadata } from "./types";

let authEnabled = false;
let authViaTailnet = false;
let authStatusLoaded = false;

export function getAuthStatusLabel(): string {
  if (!authStatusLoaded) return "Checking…";
  if (!authEnabled) return "Off";
  return authViaTailnet ? "Tailscale VPN" : "Session cookie";
}

export function updateSignOutButton(): void {
  const btn = maybeById("prefs-signout-btn");
  if (btn) {
    btn.style.display = authEnabled && !authViaTailnet ? "block" : "none";
  }
}

export async function refreshAuthStatus(): Promise<void> {
  try {
    const res = await fetch("/api/auth/status", { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as {
      enabled?: boolean;
      via_tailnet?: boolean;
    };
    authEnabled = Boolean(data.enabled);
    authViaTailnet = Boolean(data.via_tailnet);
    authStatusLoaded = true;
    updateSignOutButton();
  } catch {
    // Offline — keep last known auth state
  }
}

export function openAuthModal(message = "Enter your household passphrase to continue."): void {
  const modal = maybeById("auth-modal");
  if (!modal) return;
  const msgEl = maybeById("auth-message");
  if (msgEl) msgEl.textContent = message;
  const errEl = maybeById("auth-error");
  if (errEl) {
    errEl.style.display = "none";
    errEl.textContent = "";
  }
  modal.classList.add("open");
  setTimeout(() => maybeInputEl("auth-passphrase")?.focus(), 40);
}

export function closeAuthModal(): void {
  maybeById("auth-modal")?.classList.remove("open");
  const inp = maybeInputEl("auth-passphrase");
  if (inp) inp.value = "";
}

export async function recheckAuthIfLocked(): Promise<void> {
  if (!maybeById("auth-modal")?.classList.contains("open")) return;
  try {
    const res = await fetch("/api/auth/status", { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as {
      enabled?: boolean;
      authenticated?: boolean;
      via_tailnet?: boolean;
    };
    authEnabled = Boolean(data.enabled);
    authViaTailnet = Boolean(data.via_tailnet);
    authStatusLoaded = true;
    updateSignOutButton();
    if (!authEnabled || data.authenticated) {
      closeAuthModal();
      loadHouseholdConfig();
      syncAndRefresh(false);
      connectLiveUpdates();
    }
  } catch {
    // Still offline — leave modal state alone
  }
}

function extractAndStripUrlToken(): string | null {
  try {
    let token: string | null = null;
    const url = new URL(window.location.href);
    if (url.hash) {
      const hashParams = new URLSearchParams(url.hash.replace(/^#/, ""));
      const ht = hashParams.get("token");
      if (ht) {
        token = ht.trim();
        hashParams.delete("token");
        const nextHash = hashParams.toString();
        url.hash = nextHash ? `#${nextHash}` : "";
      }
    }
    if (!token && url.searchParams.has("token")) {
      const qt = url.searchParams.get("token");
      if (qt) token = qt.trim();
      url.searchParams.delete("token");
    }
    if (token) {
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
    return token;
  } catch {
    return null;
  }
}

export async function checkAndConsumeAuthBootstrap(): Promise<boolean> {
  const urlToken = extractAndStripUrlToken();
  if (urlToken) {
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passphrase: urlToken }),
      });
      if (res.ok) {
        authEnabled = true;
        authViaTailnet = false;
        updateSignOutButton();
        closeAuthModal();
        toast("Signed in");
        return true;
      }
    } catch {
      // Fall through to status check
    }
  }
  try {
    const res = await fetch("/api/auth/status", { cache: "no-store" });
    if (!res.ok) return true;
    const data = (await res.json()) as {
      enabled?: boolean;
      authenticated?: boolean;
      via_tailnet?: boolean;
    };
    authEnabled = Boolean(data.enabled);
    authViaTailnet = Boolean(data.via_tailnet);
    authStatusLoaded = true;
    updateSignOutButton();
    if (authEnabled && !data.authenticated) {
      openAuthModal("Enter your household passphrase to continue.");
      return false;
    }
    return true;
  } catch {
    return true;
  }
}

export async function submitAuthLogin(e: Event): Promise<void> {
  e.preventDefault();
  const inp = inputEl("auth-passphrase");
  const errEl = byId("auth-error");
  const btn = maybeButtonEl("auth-submit-btn");
  const passphrase = inp.value.trim();
  if (!passphrase) return;
  errEl.style.display = "none";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Signing in…";
  }
  try {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passphrase }),
    });
    const body = (await res.json().catch(() => ({}))) as { detail?: string };
    if (!res.ok) {
      errEl.textContent = body.detail || "Invalid passphrase";
      errEl.style.display = "block";
      return;
    }
    authEnabled = true;
    authViaTailnet = false;
    authStatusLoaded = true;
    await refreshAuthStatus();
    updateSignOutButton();
    closeAuthModal();
    toast("Signed in");
    loadHouseholdConfig();
    syncAndRefresh(false);
    connectLiveUpdates();
  } catch {
    errEl.textContent = "Server unreachable — try again when online.";
    errEl.style.display = "block";
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Sign In";
    }
  }
}

export async function logoutAuth(): Promise<void> {
  if (!confirm("Sign out of Household on this device? You'll need your household passphrase to sign back in.")) {
    return;
  }
  try {
    await fetch("/api/auth/logout", { method: "POST" });
  } catch {
    // Ignore network error on logout
  }
  closePrefsModal();
  disconnectLiveUpdates();
  openAuthModal("Signed out. Enter your household passphrase to sign back in.");
}

export function isConnectivityError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as ApiError;
  if (e.isNetworkError) return true;
  const status = e.status;
  return status === 502 || status === 503 || status === 504 || status === 0;
}

export function shortAgentError(msg: unknown): string {
  const s = String(msg || "Agent unavailable");
  if (/spending cap|spend cap|429|too_many_requests|rate_limit/i.test(s)) {
    return "AI spend cap / rate limit reached";
  }
  return s.length > 110 ? s.slice(0, 107) + "..." : s;
}

export function updateConnectionUI(): void {
  const dot = byId("conn-dot");
  const banner = byId("conn-banner");
  const bannerText = byId("conn-banner-text");
  const agentDot = byId("agent-dot");
  const chatBtnLabel = byId("chat-btn-label");
  const agentBanner = byId("agent-banner");
  const agentBannerText = byId("agent-banner-text");
  const chatSend = buttonEl("chat-send");
  const chatInput = textareaEl("chat-input");
  const qCount = app.outbox.length;
  const aCount = app.agentOutbox.length;

  // 1. Backend / Task sync status (independent of Agent errors)
  dot.classList.remove("offline", "syncing");
  banner.classList.remove("visible", "syncing");

  if (app.isSyncing && qCount > 0) {
    dot.classList.add("syncing");
    dot.title = "Syncing tasks";
    banner.classList.add("visible", "syncing");
    bannerText.textContent = `Reconnected — syncing ${qCount} queued task change(s)...`;
  } else if (app.isOffline) {
    dot.classList.add("offline");
    dot.title = "Backend offline";
    banner.classList.add("visible");
    const suffix = qCount ? ` (${qCount} task change${qCount === 1 ? "" : "s"} queued)` : "";
    bannerText.textContent = `Offline — server unreachable${suffix}. Changes are saved locally and will sync automatically when reconnected.`;
  } else {
    dot.title = "Backend connected";
    if (qCount > 0) {
      banner.classList.add("visible", "syncing");
      bannerText.textContent = `${qCount} queued task change(s) waiting to sync.`;
    }
  }

  // 2. Agent status (distinct dot on Agent button + banner inside Agent chat)
  agentDot.classList.remove("syncing", "queued", "error");
  agentBanner.classList.remove("visible", "syncing");
  chatSend.classList.remove("offline-mode");
  chatBtnLabel.textContent = aCount > 0 ? `Agent · ${aCount}` : "Agent";

  if (app.isAgentSyncing) {
    agentDot.classList.add("syncing");
    agentDot.title = "Agent syncing";
    agentBanner.classList.add("visible", "syncing");
    agentBannerText.textContent = `Sending ${aCount} queued Agent message(s)...`;
  } else if (app.agentStatus === "error") {
    agentDot.classList.add("error");
    agentDot.title = `Agent error: ${shortAgentError(app.agentLastError)}`;
    agentBanner.classList.add("visible");
    const qSuffix = aCount ? ` · ${aCount} queued` : "";
    agentBannerText.textContent = `Agent unavailable: ${shortAgentError(app.agentLastError)}${qSuffix}.`;
    if (!chatSend.disabled) chatSend.textContent = "Queue";
    chatSend.classList.add("offline-mode");
    chatInput.placeholder = "Agent unavailable — queue a message...";
  } else if (app.isOffline || aCount > 0) {
    agentDot.classList.add("queued");
    agentDot.title = app.isOffline ? "Agent offline" : `${aCount} Agent message(s) queued`;
    agentBanner.classList.add("visible", ...(app.isOffline ? [] : ["syncing"]));
    agentBannerText.textContent = app.isOffline
      ? `Offline — ${aCount ? `${aCount} Agent message(s) queued` : "messages will queue until reconnected"}.`
      : `${aCount} queued Agent message(s) waiting to send.`;
    if (app.isOffline) {
      if (!chatSend.disabled) chatSend.textContent = "Queue";
      chatSend.classList.add("offline-mode");
      chatInput.placeholder = "Offline — queue a message for Agent...";
    } else {
      if (!chatSend.disabled) chatSend.textContent = "Send";
      chatInput.placeholder = "Message Agent...";
    }
  } else {
    agentDot.title = "Agent ready";
    if (!chatSend.disabled) chatSend.textContent = "Send";
    chatInput.placeholder = "Message Agent...";
  }
}

export function setOffline(offline: boolean): void {
  const changed = app.isOffline !== offline;
  app.isOffline = offline;
  updateConnectionUI();
  if (changed && !offline) {
    if (app.outbox.length > 0) flushOutbox();
    if (app.agentOutbox.length > 0 && app.agentStatus !== "error") flushAgentOutbox();
  }
}

export async function reloadApp(): Promise<void> {
  try {
    if ("serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) await reg.update().catch(() => {});
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(`/?_reload=${Date.now()}`, { cache: "no-store", signal: controller.signal });
    clearTimeout(timer);
    if (res && res.ok && "caches" in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.open(k).then((c) => c.put("/", res.clone()))));
    }
  } catch {
    // ignore reload pre-cache failures
  }
  window.location.reload();
}

export async function api<T = Record<string, unknown>>(
  path: string,
  opts: RequestInit = {},
  timeoutMs?: number
): Promise<T> {
  const method = String(opts.method || "GET").toUpperCase();
  const effectiveTimeout = timeoutMs ?? (method === "GET" ? 2500 : 10000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), effectiveTimeout);
  try {
    const res = await fetch(path, {
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      ...opts,
    });
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({ detail: res.statusText }))) as { detail?: string };
      const err = new Error(errBody.detail || `HTTP ${res.status}`) as ApiError;
      err.status = res.status;
      if (res.status === 401 && !path.startsWith("/api/auth/")) {
        authEnabled = true;
        authViaTailnet = false;
        updateSignOutButton();
        openAuthModal("Session expired — sign in to sync.");
      }
      throw err;
    }
    return (await res.json()) as T;
  } catch (rawErr) {
    const err = rawErr as Error;
    if (err.name === "AbortError" || err instanceof TypeError) {
      const netErr = new Error("Backend unreachable") as ApiError;
      netErr.isNetworkError = true;
      throw netErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export function outboxDedupeKey(item: Partial<OutboxItem>): string | null {
  const k = item.kind;
  if (k === "create_task" || k === "create_project") {
    const rawPayload = item.payload || {};
    const { client_request_id: _ignoredReqId, ...stablePayload } = rawPayload;
    return `${k}:${JSON.stringify(stablePayload)}`;
  }
  if (k === "complete_task" || k === "reopen_task" || k === "delete_task") {
    return `${k}:${item.taskId || ""}`;
  }
  if (k === "delete_project") {
    return `${k}:${item.projectId || ""}`;
  }
  if (k === "resolve_dep") {
    return `${k}:${item.depId || ""}`;
  }
  if (k === "add_dependency") {
    return `${k}:${item.taskId || ""}:${JSON.stringify(item.payload || {})}`;
  }
  return null;
}

export function enqueueAction(item: Omit<OutboxItem, "id" | "createdAt">): boolean {
  const key = outboxDedupeKey(item);
  if (key && app.outbox.some((existing) => outboxDedupeKey(existing) === key)) {
    return false;
  }
  app.outbox.push({
    id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: new Date().toISOString(),
    ...item,
  });
  saveOutbox();
  return true;
}

export function enqueueAgentMessage(payload: { message: string; sender: string }): boolean {
  app.agentOutbox.push({
    id: `aq-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: new Date().toISOString(),
    kind: "agent_message",
    payload,
  });
  saveAgentOutbox();
  return true;
}

export async function flushAgentOutbox({ force = false }: { force?: boolean } = {}): Promise<boolean> {
  if (app.isAgentSyncing || app.agentOutbox.length === 0) return false;
  if (!force && (app.isOffline || app.agentStatus === "error")) return false;
  app.isAgentSyncing = true;
  updateConnectionUI();
  let sentAny = false;
  const agentReplies: Array<{ sender: string; reply: string }> = [];

  while (app.agentOutbox.length > 0) {
    const item = app.agentOutbox[0];
    try {
      const res = await api<{ reply: string }>(
        "/api/agent",
        { method: "POST", body: JSON.stringify(item.payload) },
        120000
      );
      agentReplies.push({ sender: item.payload.sender, reply: res.reply });
      app.agentOutbox.shift();
      app.agentStatus = "ok";
      app.agentLastError = "";
      saveAgentOutbox();
      sentAny = true;
    } catch (rawErr) {
      const err = rawErr as ApiError;
      if (err && err.status === 401) {
        openAuthModal("Session expired — sign in to sync your queued messages.");
        break;
      }
      if (err && err.isNetworkError) {
        app.isOffline = true;
        break;
      }
      // Backend is reachable, but Agent (OpenClaw/LLM) failed (e.g., 502 / 429 spend cap)
      app.agentStatus = "error";
      app.agentLastError = err.message || "Agent unavailable";
      break;
    }
  }

  app.isAgentSyncing = false;
  updateConnectionUI();

  if (agentReplies.length > 0) {
    for (const r of agentReplies) {
      appendChatMessage(r.sender, "agent", r.reply);
    }
    toast("Agent replied to queued message — tap Agent to view");
    refresh();
  }
  return sentAny;
}

export async function retryAgentQueue(): Promise<void> {
  app.agentStatus = "ok";
  app.agentLastError = "";
  updateConnectionUI();
  if (app.agentOutbox.length > 0) {
    const ok = await flushAgentOutbox({ force: true });
    if (!ok && (app.agentStatus as AgentStatus) === "error") {
      toast(`Agent still unavailable: ${shortAgentError(app.agentLastError)}`);
    }
  } else {
    toast("Agent status reset");
  }
}

export function clearAgentQueue(): void {
  const n = app.agentOutbox.length;
  app.agentOutbox = [];
  app.agentStatus = "ok";
  app.agentLastError = "";
  saveAgentOutbox();
  toast(n ? `Cleared ${n} queued Agent message(s)` : "Agent queue cleared");
}

export async function flushOutbox(): Promise<boolean> {
  if (app.isSyncing || app.outbox.length === 0) return false;
  app.isSyncing = true;
  updateConnectionUI();
  let syncedAny = false;

  while (app.outbox.length > 0) {
    const item = app.outbox[0];
    try {
      if (item.kind === "create_task") {
        if (Array.isArray(item.pendingBlockers) && item.pendingBlockers.length > 0) {
          await api("/api/tasks/graph", {
            method: "POST",
            body: JSON.stringify({
              ...item.payload,
              blockers: item.pendingBlockers.map((bp) => bp.payload || bp),
            }),
          });
        } else {
          await api("/api/tasks", {
            method: "POST",
            body: JSON.stringify(item.payload),
          });
        }
      } else if (item.kind === "create_project") {
        await api("/api/projects", { method: "POST", body: JSON.stringify(item.payload) });
      } else if (item.kind === "complete_task" && item.taskId) {
        await api(`/api/tasks/${encodeURIComponent(item.taskId)}/complete`, {
          method: "POST",
          body: JSON.stringify(item.payload),
        });
      } else if (item.kind === "resolve_dep" && item.depId) {
        await api(`/api/dependencies/${encodeURIComponent(item.depId)}/resolve`, {
          method: "POST",
          body: JSON.stringify(item.payload),
        });
      } else if (item.kind === "move_project" && item.projectId) {
        await api(`/api/projects/${encodeURIComponent(item.projectId)}/move`, {
          method: "POST",
          body: JSON.stringify(item.payload),
        });
      } else if (item.kind === "update_project" && item.projectId) {
        await api(`/api/projects/${encodeURIComponent(item.projectId)}`, {
          method: "PATCH",
          body: JSON.stringify(item.payload),
        });
      } else if (item.kind === "update_task" && item.taskId) {
        await api(`/api/tasks/${encodeURIComponent(item.taskId)}`, {
          method: "PATCH",
          body: JSON.stringify(item.payload),
        });
      } else if (item.kind === "checklist_ops" && item.taskId) {
        await api(`/api/tasks/${encodeURIComponent(item.taskId)}/checklist`, {
          method: "POST",
          body: JSON.stringify(item.payload),
        });
      } else if (item.kind === "reopen_task" && item.taskId) {
        await api(`/api/tasks/${encodeURIComponent(item.taskId)}/reopen`, {
          method: "POST",
          body: JSON.stringify(item.payload),
        });
      } else if (item.kind === "delete_task" && item.taskId) {
        const q = new URLSearchParams({
          delete_downstream: item.deleteDownstream ? "true" : "false",
          actor: item.actor || "Shared",
        });
        await api(`/api/tasks/${encodeURIComponent(item.taskId)}?${q.toString()}`, {
          method: "DELETE",
        });
      } else if (item.kind === "add_dependency" && item.taskId) {
        await api(`/api/tasks/${encodeURIComponent(item.taskId)}/dependencies`, {
          method: "POST",
          body: JSON.stringify(item.payload),
        });
      } else if (item.kind === "delete_project" && item.projectId) {
        const q = new URLSearchParams({
          delete_tasks: item.deleteTasks ? "true" : "false",
          actor: item.actor || "Shared",
        });
        await api(`/api/projects/${encodeURIComponent(item.projectId)}?${q.toString()}`, {
          method: "DELETE",
        });
      }
      app.outbox.shift();
      saveOutbox();
      syncedAny = true;
    } catch (rawErr) {
      const err = rawErr as ApiError;
      if (err?.status === 401) {
        openAuthModal("Session expired — sign in to sync your queued changes.");
        break;
      }
      if (isConnectivityError(err)) {
        app.isOffline = true;
        break;
      }
      // Drop idempotent "already gone" 404s; quarantine other failed edits so nothing is silently lost
      const isIdempotent404 =
        err?.status === 404 &&
        (item.kind === "complete_task" ||
          item.kind === "delete_task" ||
          item.kind === "delete_project" ||
          item.kind === "resolve_dep");
      app.outbox.shift();
      saveOutbox();
      if (!isIdempotent404) {
        try {
          const prev = JSON.parse(localStorage.getItem("hh_outbox_failed_v1") || "[]");
          const failedList = Array.isArray(prev) ? prev : [];
          failedList.push({ item, error: err?.message || "Sync failed", failedAt: new Date().toISOString() });
          localStorage.setItem("hh_outbox_failed_v1", JSON.stringify(failedList.slice(-20)));
        } catch {
          // ignore storage quota errors
        }
        toast(`Offline edit failed to sync: ${err?.message || "server error"}`);
      }
    }
  }

  app.isSyncing = false;
  if (app.outbox.length === 0) app.isOffline = false;
  updateConnectionUI();

  if (syncedAny) {
    toast("Synced queued offline changes!");
  }
  return syncedAny;
}

export interface ProjectedView {
  projList: Project[];
  nextList: Task[];
  blockedList: Task[];
  doneList: Task[];
}

export function applyOutboxToView(
  projects: Project[],
  nextActions: Task[],
  blockedTasks: Task[],
  completedTasks: Task[] = []
): ProjectedView {
  let projList: Project[] = projects.map((p) => ({ ...p }));
  let nextList: Task[] = nextActions.map((t) => ({ ...t }));
  let blockedList: Task[] = blockedTasks.map((t) => ({ ...t, blockers: [...(t.blockers || [])] }));
  let doneList: Task[] = completedTasks.map((t) => ({ ...t }));

  for (const item of app.outbox) {
    const p = (item.payload || {}) as Record<string, unknown>;
    if (item.kind === "create_project") {
      projList.unshift({
        id: item.id,
        title: String(p.title || ""),
        description: String(p.description || ""),
        scope: String(p.scope || p.actor || "Shared"),
        status: "active",
        priority: String(p.priority || "medium"),
        metadata: (p.metadata as Record<string, unknown>) || {},
        created_at: "",
        updated_at: "",
        deleted_at: null,
        _queued: true,
      });
    } else if (item.kind === "create_task") {
      const proj = projList.find((pr) => pr.id === p.project_id);
      const ownPrio = String(p.priority || "inherit");
      const effPrio = ownPrio === "inherit" ? (proj ? proj.priority || "medium" : "medium") : ownPrio;
      nextList.unshift({
        id: item.id,
        title: String(p.title || ""),
        description: String(p.description || ""),
        scope: String(p.scope || p.actor || "Shared"),
        status: "todo",
        project_id: (p.project_id as string | null) || null,
        project_title: proj ? proj.title : null,
        priority: ownPrio,
        effective_priority: effPrio,
        due_escalated: false,
        due_at: (p.due_at as string | null) || null,
        defer_until: (p.defer_until as string | null) || null,
        recurrence: (p.recurrence as Recurrence | null) || null,
        remind_at: (p.remind_at as string | null) || null,
        reminded_at: null,
        due_reminded_at: null,
        last_completed_at: null,
        can_undo_roll: false,
        tags: [],
        metadata: (p.metadata as TaskMetadata) || {},
        created_at: "",
        updated_at: "",
        completed_at: null,
        deleted_at: null,
        unblocks_count: 0,
        _queued: true,
      });
    } else if (item.kind === "complete_task") {
      const found = nextList.find((t) => t.id === item.taskId);
      nextList = nextList.filter((t) => t.id !== item.taskId);
      if (found) doneList.unshift({ ...found, status: "done", _queued: true });
    } else if (item.kind === "reopen_task") {
      const found = doneList.find((t) => t.id === item.taskId);
      doneList = doneList.filter((t) => t.id !== item.taskId);
      if (found) nextList.unshift({ ...found, status: "todo", _queued: true });
    } else if (item.kind === "resolve_dep") {
      blockedList = blockedList
        .map((t) => ({ ...t, blockers: (t.blockers || []).filter((b) => b.id !== item.depId) }))
        .filter((t) => (t.blockers || []).length > 0);
    } else if (item.kind === "move_project") {
      projList = projList.map((pr) =>
        pr.id === item.projectId ? { ...pr, scope: String(p.new_scope || pr.scope), _queued: true } : pr
      );
    } else if (item.kind === "update_project") {
      projList = projList.map((pr) =>
        pr.id === item.projectId
          ? {
              ...pr,
              title: (p.title as string | undefined) ?? pr.title,
              description: (p.description as string | undefined) ?? pr.description,
              status: String(p.status || pr.status),
              priority: String(p.priority || pr.priority),
              metadata: { ...(pr.metadata || {}), ...((p.metadata as Record<string, unknown>) || {}) },
              _queued: true,
            }
          : pr
      );
      if (p.status && p.status !== "active") {
        nextList = nextList.filter((t) => t.project_id !== item.projectId);
      }
    } else if (item.kind === "update_task") {
      const patchTask = (t: Task): Task =>
        t.id === item.taskId
          ? {
              ...t,
              title: (p.title as string | undefined) ?? t.title,
              description: (p.description as string | undefined) ?? t.description,
              project_id: p.clear_project ? null : ((p.project_id as string | null | undefined) ?? t.project_id),
              project_title: p.clear_project
                ? null
                : p.project_id
                  ? projList.find((pr) => pr.id === p.project_id)?.title || t.project_title
                  : t.project_title,
              scope: String(p.scope || t.scope),
              priority: String(p.priority || t.priority),
              due_at: p.clear_due_at ? null : ((p.due_at as string | null | undefined) ?? t.due_at),
              defer_until: p.clear_defer_until
                ? null
                : ((p.defer_until as string | null | undefined) ?? t.defer_until),
              recurrence: p.clear_recurrence
                ? null
                : p.recurrence !== undefined
                  ? (p.recurrence as Recurrence | null)
                  : t.recurrence,
              remind_at: p.clear_remind_at
                ? null
                : p.remind_at !== undefined
                  ? (p.remind_at as string | null)
                  : t.remind_at,
              reminded_at: p.clear_remind_at || p.remind_at ? null : t.reminded_at,
              metadata: { ...(t.metadata || {}), ...((p.metadata as TaskMetadata) || {}) },
              _queued: true,
            }
          : t;
      nextList = nextList.map(patchTask);
      blockedList = blockedList.map(patchTask);
    } else if (item.kind === "delete_task") {
      nextList = nextList.filter((t) => t.id !== item.taskId);
      blockedList = blockedList.filter((t) => t.id !== item.taskId);
    } else if (item.kind === "delete_project") {
      projList = projList.filter((pr) => pr.id !== item.projectId);
      if (item.deleteTasks) {
        nextList = nextList.filter((t) => t.project_id !== item.projectId);
        blockedList = blockedList.filter((t) => t.project_id !== item.projectId);
      } else {
        const unlink = (t: Task): Task =>
          t.project_id === item.projectId ? { ...t, project_id: null, project_title: null } : t;
        nextList = nextList.map(unlink);
        blockedList = blockedList.map(unlink);
      }
    }
  }
  return { projList, nextList, blockedList, doneList };
}

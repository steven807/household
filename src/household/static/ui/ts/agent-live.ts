/** Agent chat submission, pull-to-refresh, SSE live updates, Web Push alerts, viewport, and boot. */

import {
  applyCompactMode,
  applyPersonalOnly,
  applyShowIds,
  applyMode,
  applyTheme,
  closeActivitySheet,
  closeHelpSheet,
  closeNotificationsSheet,
  closePrefsModal,
  closeQrModal,
  closeTagsSheet,
  closeTrashSheet,
  refresh,
  setActiveUser,
  syncAndRefresh,
} from "./actions";
import { closeDeleteConfirm, closeDetailModal } from "./detail-modal";
import { closeExportModal } from "./export-modal";
import {
  capturePendingDeepLink,
  closeShareModal,
  openDeepLinkUrl,
  openPendingDeepLinkIfReady,
} from "./share";
import { autoGrow } from "./detail-tabs";
import { buttonEl, byId, maybeById, maybeInputEl } from "./dom";
import {
  cloneFilterState,
  createNavController,
  createNavSnapshot,
  setActiveNavController,
} from "./history";
import { render, syncTabHighlights } from "./render";
import {
  app,
  appendChatMessage,
  applyHouseholdConfig,
  closeChatSheet,
  loadHouseholdConfig,
  openChatSheet,
  renderChatMessages,
  saveChatHistory,
  toast,
} from "./state";
import {
  api,
  checkAndConsumeAuthBootstrap,
  enqueueAgentMessage,
  isConnectivityError,
  recheckAuthIfLocked,
  setOffline,
  shortAgentError,
  updateConnectionUI,
} from "./sync";
import type { ApiError } from "./types";

export async function sendAgentMessage(e: Event, inputId = "chat-input"): Promise<void> {
  e.preventDefault();
  const input = byId<HTMLTextAreaElement | HTMLInputElement>(inputId);
  const chatBtn = buttonEl("chat-send");
  const message = input.value.trim();
  if (!message) return;

  const payload = { message, sender: app.activeUser };
  input.value = "";
  autoGrow(input);
  appendChatMessage(app.activeUser, "user", message);
  openChatSheet();

  if (app.isOffline || app.agentStatus === "error") {
    enqueueAgentMessage(payload);
    appendChatMessage(
      app.activeUser,
      "queued",
      app.isOffline
        ? "Saved offline — Agent will reply automatically once reconnected."
        : `Agent unavailable (${shortAgentError(app.agentLastError)}) — message queued. Tap Retry when ready.`
    );
    toast("Question queued for Agent");
    return;
  }

  const sender = app.activeUser;
  const thinkingId = `pending-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const replaceThinking = (role: "agent" | "queued", text: string): void => {
    const history = app.chatHistory[sender];
    if (!Array.isArray(history)) return;
    const idx = history.findIndex((m) => m && m.id === thinkingId);
    if (idx === -1) return;
    history[idx] = { role, text, ts: new Date().toISOString() };
    saveChatHistory();
    renderChatMessages();
  };

  chatBtn.disabled = true;
  chatBtn.textContent = "...";
  appendChatMessage(sender, "agent", "Thinking...", thinkingId);

  try {
    const res = await api<{ reply: string }>(
      "/api/agent",
      { method: "POST", body: JSON.stringify(payload) },
      120000
    );
    app.agentStatus = "ok";
    app.agentLastError = "";
    replaceThinking("agent", res.reply);
    refresh();
  } catch (rawErr) {
    const err = rawErr as ApiError;
    if (err && err.isNetworkError) {
      setOffline(true);
      enqueueAgentMessage(payload);
      replaceThinking(
        "queued",
        "Connection lost — saved offline and will send automatically when reconnected."
      );
    } else {
      // Backend is reachable, but Agent (OpenClaw/LLM) failed (e.g., 502 / 429 spend cap)
      app.agentStatus = "error";
      app.agentLastError = err.message || "Agent unavailable";
      enqueueAgentMessage(payload);
      replaceThinking(
        "queued",
        `Agent unavailable (${shortAgentError(app.agentLastError)}) — message queued. Tap Retry when ready.`
      );
    }
  } finally {
    chatBtn.disabled = false;
    updateConnectionUI();
  }
}

function initPullToRefresh(): void {
  const scroller = byId("scroll-area");
  const ptr = byId("ptr-indicator");
  let startY = 0;
  let pulling = false;
  let dist = 0;
  const THRESHOLD = 68;

  scroller.addEventListener(
    "touchstart",
    (e: TouchEvent) => {
      if (scroller.scrollTop <= 0 && e.touches.length === 1) {
        startY = e.touches[0].clientY;
        pulling = true;
        dist = 0;
      }
    },
    { passive: true }
  );

  scroller.addEventListener(
    "touchmove",
    (e: TouchEvent) => {
      if (!pulling) return;
      const dy = e.touches[0].clientY - startY;
      if (dy > 6 && scroller.scrollTop <= 0) {
        dist = Math.min(dy * 0.55, 96);
        ptr.style.transition = "none";
        ptr.style.height = `${dist}px`;
        ptr.textContent = dist >= THRESHOLD ? "Release to refresh" : "Pull down to refresh";
      } else {
        pulling = false;
        ptr.style.height = "0px";
      }
    },
    { passive: true }
  );

  scroller.addEventListener("touchend", async () => {
    if (!pulling) return;
    pulling = false;
    ptr.style.transition = "height 0.18s ease";
    if (dist >= THRESHOLD) {
      ptr.style.height = "40px";
      ptr.textContent = "Refreshing...";
      await syncAndRefresh(false);
      setTimeout(() => {
        ptr.style.height = "0px";
      }, 220);
    } else {
      ptr.style.height = "0px";
    }
    dist = 0;
  });
}

let eventSource: EventSource | null = null;
let isProbing = false;

export async function probeConnection(): Promise<void> {
  if (isProbing || document.visibilityState === "hidden") return;
  isProbing = true;
  try {
    await api("/api/health", {}, 1500);
    if (app.isOffline) {
      setOffline(false);
      await syncAndRefresh(false);
      connectLiveUpdates();
    }
  } catch (err) {
    if (isConnectivityError(err)) {
      setOffline(true);
    }
  } finally {
    isProbing = false;
  }
}

let sseReconnectTimer: number | null = null;
let sseReconnectDelayMs = 2000;

export function connectLiveUpdates(): void {
  if (eventSource || !("EventSource" in window)) return;
  if (document.visibilityState === "hidden") return;
  if (sseReconnectTimer !== null) {
    clearTimeout(sseReconnectTimer);
    sseReconnectTimer = null;
  }
  eventSource = new EventSource("/api/events");
  eventSource.addEventListener("connected", () => {
    sseReconnectDelayMs = 2000;
    if (app.isOffline) {
      setOffline(false);
      syncAndRefresh(false);
    }
  });
  eventSource.addEventListener("update", () => {
    if (!app.isSyncing) refresh();
  });
  eventSource.onerror = () => {
    if (eventSource && eventSource.readyState === EventSource.CLOSED) {
      eventSource = null;
      if (document.visibilityState === "visible" && sseReconnectTimer === null) {
        const delay = sseReconnectDelayMs;
        sseReconnectDelayMs = Math.min(sseReconnectDelayMs * 2, 30000);
        sseReconnectTimer = window.setTimeout(() => {
          sseReconnectTimer = null;
          connectLiveUpdates();
        }, delay);
      }
    }
    if (document.visibilityState === "visible") {
      probeConnection();
    }
  };
}

export function disconnectLiveUpdates(): void {
  if (sseReconnectTimer !== null) {
    clearTimeout(sseReconnectTimer);
    sseReconnectTimer = null;
  }
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

export async function hasLocalPushSubscription(): Promise<boolean> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    return false;
  }
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (!sub) return false;
    if ("Notification" in window && Notification.permission !== "granted") return false;
    return true;
  } catch {
    return false;
  }
}

export async function updateAlertButtonState(): Promise<void> {
  const btn = maybeById("alerts-btn");
  const disableBtn = maybeById("alerts-disable-btn");
  if (!btn) return;
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    btn.textContent = "Alerts (Home Screen App)";
    if (disableBtn) disableBtn.style.display = "none";
    return;
  }
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  if (sub) {
    btn.textContent = "Alerts On · Test";
    btn.classList.add("enabled");
    if (disableBtn) disableBtn.style.display = "inline-block";
  } else {
    btn.textContent = "Enable Alerts";
    btn.classList.remove("enabled");
    if (disableBtn) disableBtn.style.display = "none";
  }
}

export async function disableAlerts(): Promise<void> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) {
      try {
        await api("/api/push/unsubscribe", {
          method: "POST",
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
      } catch {
        // Still unsubscribe locally even if server is unreachable
      }
      await sub.unsubscribe();
    }
    await updateAlertButtonState();
    toast("Push alerts disabled on this device");
  } catch (rawErr) {
    const err = rawErr as Error;
    toast(`Could not disable alerts: ${err.message}`);
  }
}

export async function handleAlertsClick(): Promise<void> {
  if (app.isOffline) {
    toast("Cannot configure alerts while offline");
    return;
  }
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    toast("Install to your Home Screen first (Safari: Share → Add to Home Screen; Chrome: ⋮ → Install app)");
    return;
  }
  try {
    const reg = await navigator.serviceWorker.register("/sw.js");
    let sub = await reg.pushManager.getSubscription();
    if (sub) {
      await api("/api/push/subscribe", {
        method: "POST",
        body: JSON.stringify({ scope: app.activeUser, subscription: sub.toJSON() }),
      });
      const res = await api<{ sent: number; errors?: string[] }>("/api/push/test", {
        method: "POST",
        body: JSON.stringify({ scope: app.activeUser }),
      });
      if (res.sent > 0) {
        toast(`Sent test alert to ${app.activeUser} (${res.sent} device)`);
      } else if (res.errors && res.errors.length) {
        toast(`Alert failed: ${res.errors[0]}`);
      } else {
        toast(`No subscribed devices for ${app.activeUser}`);
      }
      return;
    }
    const perm = await Notification.requestPermission();
    if (perm !== "granted") {
      toast("Notifications permission denied");
      return;
    }
    const { publicKey } = await api<{ publicKey: string }>("/api/push/vapid-public-key");
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
    await api("/api/push/subscribe", {
      method: "POST",
      body: JSON.stringify({ scope: app.activeUser, subscription: sub.toJSON() }),
    });
    await updateAlertButtonState();
    toast(`Push alerts enabled for ${app.activeUser}!`);
  } catch (rawErr) {
    const err = rawErr as Error;
    toast(`Alerts error: ${err.message}`);
  }
}

function isTextInputElement(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (!el) return false;
  if (el.tagName === "TEXTAREA") return true;
  if (el.tagName === "INPUT") {
    const t = (el as HTMLInputElement).type;
    return !["checkbox", "radio", "button", "submit"].includes(t);
  }
  return false;
}

function scrollFocusedInputIntoView(): void {
  const active = document.activeElement;
  if (!active || active.id === "chat-input") return;
  if (!isTextInputElement(active)) return;
  try {
    active.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
  } catch {
    try {
      active.scrollIntoView(false);
    } catch {
      // ignore
    }
  }
}

function syncVisualViewport(scrollActive = false): void {
  const vv = window.visualViewport;
  const active = document.activeElement;
  const inputFocused = isTextInputElement(active);
  if (vv) {
    const kbOpen = inputFocused || window.innerHeight - vv.height > 120;
    document.body.classList.toggle("keyboard-open", kbOpen);
    if (kbOpen) {
      document.documentElement.style.setProperty("--vvh", `${vv.height}px`);
      document.documentElement.style.setProperty("--vvt", `${vv.offsetTop}px`);
    } else {
      document.documentElement.style.setProperty("--vvh", "100dvh");
      document.documentElement.style.setProperty("--vvt", "0px");
      if (window.scrollY !== 0) window.scrollTo(0, 0);
    }
  } else {
    document.body.classList.toggle("keyboard-open", inputFocused);
  }
  if (maybeById("chat-sheet")?.classList.contains("open")) {
    const box = maybeById("chat-messages");
    if (box) box.scrollTop = box.scrollHeight;
  } else if (scrollActive && inputFocused) {
    requestAnimationFrame(scrollFocusedInputIntoView);
  }
}

const DISMISSIBLE_OVERLAYS: ReadonlyArray<{ id: string; close: () => void }> = [
  { id: "confirm-modal", close: () => closeDeleteConfirm(true) },
  { id: "share-modal", close: () => closeShareModal() },
  { id: "export-modal", close: () => closeExportModal() },
  { id: "qr-modal", close: () => closeQrModal() },
  { id: "detail-modal", close: () => closeDetailModal() },
  { id: "prefs-modal", close: () => closePrefsModal() },
  { id: "chat-sheet", close: () => closeChatSheet() },
  { id: "help-sheet", close: () => closeHelpSheet() },
  { id: "notifications-sheet", close: () => closeNotificationsSheet() },
  { id: "activity-sheet", close: () => closeActivitySheet() },
  { id: "trash-sheet", close: () => closeTrashSheet() },
  { id: "tags-sheet", close: () => closeTagsSheet() },
];

function getTopOpenOverlay(): { id: string; close: () => void } | null {
  for (const entry of DISMISSIBLE_OVERLAYS) {
    if (maybeById(entry.id)?.classList.contains("open")) {
      return entry;
    }
  }
  return null;
}

function initEscapeKeyDismissal(): void {
  document.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) {
      return;
    }
    const tagBox = maybeById("d-tag-suggestions");
    if (tagBox?.classList.contains("open")) {
      tagBox.classList.remove("open");
      e.preventDefault();
      return;
    }
    const top = getTopOpenOverlay();
    if (!top) return;
    e.preventDefault();
    top.close();
  });
}

function initHistoryNavigation(): void {
  if (typeof window.history?.pushState !== "function" || typeof window.history?.replaceState !== "function") {
    return;
  }

  const controller = createNavController({
    history: window.history,
    getSnapshot: () => createNavSnapshot(app.activeTab, app.filterState),
    applySnapshot: (snap) => {
      app.activeTab = snap.tab;
      app.filterState = cloneFilterState(snap.filter);
      const inp = maybeInputEl("filter-input");
      if (inp) inp.value = app.filterState.query;
      syncTabHighlights();
      render();
      const sa = maybeById("scroll-area");
      if (sa) sa.scrollTop = 0;
    },
    getTopOpenOverlay,
  });

  setActiveNavController(controller);
  controller.init();

  if (typeof MutationObserver !== "undefined") {
    const observer = new MutationObserver(() => {
      controller.syncOverlaySentinel();
    });
    for (const entry of DISMISSIBLE_OVERLAYS) {
      const el = maybeById(entry.id);
      if (el) {
        observer.observe(el, { attributes: true, attributeFilter: ["class"] });
      }
    }
  }

  window.addEventListener("popstate", (e: PopStateEvent) => {
    controller.handlePopState(e.state);
  });
}

export function boot(): void {
  initPullToRefresh();
  initHistoryNavigation();
  initEscapeKeyDismissal();

  // Background reconnect heartbeat while offline or with queued items
  setInterval(async () => {
    if (document.visibilityState === "hidden") return;
    if (!app.isOffline && app.outbox.length === 0) return;
    await probeConnection();
  }, 15000);

  window.addEventListener("offline", () => {
    setOffline(true);
  });
  window.addEventListener("online", () => {
    recheckAuthIfLocked();
    probeConnection();
    connectLiveUpdates();
    syncAndRefresh(false);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      recheckAuthIfLocked();
      probeConnection();
      connectLiveUpdates();
      syncAndRefresh(false);
    } else {
      disconnectLiveUpdates();
    }
  });

  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", () => syncVisualViewport(true));
    window.visualViewport.addEventListener("scroll", () => syncVisualViewport(false));
  }
  document.addEventListener("focusin", () => {
    setTimeout(() => syncVisualViewport(true), 60);
    setTimeout(() => syncVisualViewport(true), 320);
  });
  document.addEventListener("focusout", () => setTimeout(() => syncVisualViewport(false), 140));
  syncVisualViewport(false);

  // Boot: render cached view immediately, then check auth + sync + fetch fresh data + live SSE
  applyHouseholdConfig();
  setActiveUser(app.activeUser);
  applyCompactMode();
  applyPersonalOnly();
  applyShowIds();
  applyMode();
  applyTheme();
  if (window.matchMedia) {
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
      if (app.mode === "auto") applyMode();
    });
  }
  updateConnectionUI();
  render();
  capturePendingDeepLink();
  checkAndConsumeAuthBootstrap().then(async (authed) => {
    if (!authed) return;
    loadHouseholdConfig();
    connectLiveUpdates();
    await syncAndRefresh(false);
    openPendingDeepLinkIfReady();
  });
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", (event: MessageEvent) => {
      const data = event.data as { type?: string; url?: string } | null;
      if (data && data.type === "hh-open-url" && typeof data.url === "string") {
        void openDeepLinkUrl(data.url);
      }
    });
    navigator.serviceWorker.register("/sw.js").then(updateAlertButtonState).catch(() => {});
  }
}

/** Deep-link URL handling and Share modal (copy link, native share, push-to-member). */

import { syncAndRefresh } from "./actions";
import { api } from "./api";
import { openDetailModal } from "./detail-modal";
import { maybeById, maybeInputEl } from "./dom";
import { openExportModal } from "./export-modal";
import { app, getConfiguredMembers, toast } from "./state";

export interface DeepLinkTarget {
  kind: "task" | "project";
  id: string;
}

interface PushShareResponse {
  ok?: boolean;
  url?: string;
  targets?: string[];
  sent?: number;
  matched_devices?: number;
  errors?: string[];
}

let pendingDeepLink: DeepLinkTarget | null = null;
let openInAppTarget: DeepLinkTarget | null = null;
let activeShareTarget: { kind: "task" | "project"; id: string; title: string; url: string } | null =
  null;

function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  if (nav && nav.standalone === true) return true;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia("(display-mode: standalone)").matches;
  }
  return false;
}

function isMobileBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  return /iPhone|iPad|iPod|Android/i.test(navigator.userAgent || "") && !isStandalonePwa();
}

export function hideOpenInAppBanner(): void {
  const banner = maybeById("d-open-in-app-banner");
  if (banner) banner.style.display = "none";
  openInAppTarget = null;
}

function showOpenInAppBanner(target: DeepLinkTarget): void {
  const banner = maybeById("d-open-in-app-banner");
  const textEl = maybeById("d-open-in-app-text");
  const btnEl = maybeById("d-open-in-app-btn") as HTMLButtonElement | null;
  if (!banner || !textEl || !btnEl) return;
  openInAppTarget = target;
  textEl.textContent = "Viewing in browser";
  btnEl.textContent = "Open in app";
  btnEl.disabled = false;
  btnEl.style.display = "inline-flex";
  banner.style.display = "flex";
}

export async function openCurrentItemInApp(): Promise<void> {
  if (!openInAppTarget) return;
  const target = openInAppTarget;
  const me = (app.activeUser || "").trim();
  const textEl = maybeById("d-open-in-app-text");
  const btnEl = maybeById("d-open-in-app-btn") as HTMLButtonElement | null;
  if (!me) {
    toast("Select your name in Preferences first");
    return;
  }
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = "Sending…";
  }
  try {
    const res = await api<PushShareResponse>("/api/push/share", {
      method: "POST",
      body: JSON.stringify({
        kind: target.kind,
        id: target.id,
        target_scope: me,
        actor: me,
        note: "",
      }),
    });
    const sent = Number(res.sent || 0);
    const matched = Number(res.matched_devices || 0);
    if (sent > 0) {
      if (textEl) textEl.textContent = "Notification sent — tap it to open in Household.";
      if (btnEl) {
        btnEl.textContent = "Resend";
        btnEl.disabled = false;
      }
      toast("Tap the notification to open in Household");
    } else if (matched === 0) {
      if (textEl) textEl.textContent = `Push alerts aren't enabled for ${me} yet.`;
      if (btnEl) {
        btnEl.textContent = "Open in app";
        btnEl.disabled = false;
      }
      toast(`Enable alerts for ${me} in the app first`);
    } else {
      if (textEl) textEl.textContent = "Could not send notification.";
      if (btnEl) {
        btnEl.textContent = "Retry";
        btnEl.disabled = false;
      }
      toast("Push delivery failed");
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Could not send notification.";
    if (textEl) textEl.textContent = msg;
    if (btnEl) {
      btnEl.textContent = "Retry";
      btnEl.disabled = false;
    }
    toast(msg);
  }
}

export function buildDeepLinkUrl(kind: "task" | "project", id: string): string {
  const origin =
    typeof window !== "undefined" && window.location?.origin ? window.location.origin : "";
  const param = kind === "project" ? "project" : "task";
  return `${origin}/?${param}=${encodeURIComponent(id)}`;
}

export function parseDeepLinkFromUrl(rawUrl: string): DeepLinkTarget | null {
  try {
    const base =
      typeof window !== "undefined" && window.location?.origin
        ? window.location.origin
        : "http://localhost";
    const parsed = new URL(rawUrl, base);
    const taskId = parsed.searchParams.get("task")?.trim();
    if (taskId) return { kind: "task", id: taskId };
    const projectId = parsed.searchParams.get("project")?.trim();
    if (projectId) return { kind: "project", id: projectId };
    return null;
  } catch {
    return null;
  }
}

function stripDeepLinkParamsFromLocation(): void {
  try {
    if (typeof window === "undefined" || typeof window.history?.replaceState !== "function") {
      return;
    }
    const url = new URL(window.location.href);
    let changed = false;
    if (url.searchParams.has("task")) {
      url.searchParams.delete("task");
      changed = true;
    }
    if (url.searchParams.has("project")) {
      url.searchParams.delete("project");
      changed = true;
    }
    if (changed) {
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    }
  } catch {
    // Ignore history API errors
  }
}

function hasItemInCache(target: DeepLinkTarget): boolean {
  if (target.kind === "project") {
    return (app.stateCache.projects || []).some((p) => p.id === target.id);
  }
  return (
    (app.stateCache.nextActions || []).some((t) => t.id === target.id) ||
    (app.stateCache.blockedTasks || []).some((t) => t.id === target.id) ||
    (app.stateCache.completedTasks || []).some((t) => t.id === target.id) ||
    (app.stateCache.allTasks || []).some((t) => t.id === target.id)
  );
}

export function capturePendingDeepLink(): void {
  if (typeof window === "undefined" || !window.location?.href) return;
  const parsed = parseDeepLinkFromUrl(window.location.href);
  if (parsed) {
    pendingDeepLink = parsed;
  }
}

export function openPendingDeepLinkIfReady(): boolean {
  if (!pendingDeepLink) return false;
  const target = pendingDeepLink;
  pendingDeepLink = null;
  stripDeepLinkParamsFromLocation();
  openDetailModal(target.kind, target.id);
  if (isMobileBrowser() && maybeById("detail-modal")?.classList.contains("open")) {
    showOpenInAppBanner(target);
  }
  return true;
}

export async function openDeepLinkUrl(rawUrl: string): Promise<void> {
  const target = parseDeepLinkFromUrl(rawUrl);
  if (!target) return;
  if (!hasItemInCache(target)) {
    try {
      await syncAndRefresh(false);
    } catch {
      // Fall through to openDetailModal so user gets feedback if still missing
    }
  }
  stripDeepLinkParamsFromLocation();
  openDetailModal(target.kind, target.id);
}

async function copyLinkText(text: string): Promise<boolean> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback below.
    }
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

export function openShareModal(kind: "task" | "project", id: string): void {
  const modal = maybeById("share-modal");
  if (!modal || !id) return;

  let title = kind === "project" ? "Project" : "Task";
  let isList = false;
  if (kind === "project") {
    const proj = (app.stateCache.projects || []).find((p) => p.id === id);
    if (proj) {
      title = proj.title || title;
      isList = proj.status === "list";
    }
  } else {
    const task =
      (app.stateCache.nextActions || []).find((t) => t.id === id) ||
      (app.stateCache.blockedTasks || []).find((t) => t.id === id) ||
      (app.stateCache.completedTasks || []).find((t) => t.id === id) ||
      (app.stateCache.allTasks || []).find((t) => t.id === id);
    if (task) title = task.title || title;
  }

  const url = buildDeepLinkUrl(kind, id);
  activeShareTarget = { kind, id, title, url };

  const heading = maybeById("share-title");
  if (heading) {
    heading.textContent = isList ? "Share List" : kind === "project" ? "Share Project" : "Share Task";
  }
  const sub = maybeById("share-subtitle");
  if (sub) sub.textContent = title;

  const urlInput = maybeInputEl("share-url");
  if (urlInput) urlInput.value = url;

  const noteInput = maybeInputEl("share-note");
  if (noteInput) noteInput.value = "";

  const statusEl = maybeById("share-status");
  if (statusEl) {
    statusEl.textContent = "";
    statusEl.style.display = "none";
  }

  const membersWrap = maybeById("share-members-wrap");
  const membersList = maybeById("share-members-list");
  if (membersWrap && membersList) {
    const activeLow = (app.activeUser || "").trim().toLowerCase();
    const others = getConfiguredMembers().filter((m) => m.toLowerCase() !== activeLow);
    if (others.length > 0) {
      membersList.innerHTML = "";
      for (const m of others) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "primary-btn";
        btn.style.flex = "1";
        btn.style.minWidth = "120px";
        btn.textContent = `Send to ${m}`;
        btn.addEventListener("click", () => {
          void sendSharePush(m);
        });
        membersList.appendChild(btn);
      }
      membersWrap.style.display = "block";
    } else {
      membersList.innerHTML = "";
      membersWrap.style.display = "none";
    }
  }

  const nativeBtn = maybeById("share-native-btn");
  if (nativeBtn) {
    nativeBtn.style.display = typeof navigator.share === "function" ? "inline-flex" : "none";
  }

  const exportBtn = maybeById("share-export-btn");
  if (exportBtn) {
    exportBtn.style.display = kind === "project" ? "inline-flex" : "none";
  }

  modal.classList.add("open");
}

export function closeShareModal(): void {
  const modal = maybeById("share-modal");
  if (modal) modal.classList.remove("open");
  activeShareTarget = null;
}

export async function copyShareUrl(): Promise<void> {
  if (!activeShareTarget) return;
  const ok = await copyLinkText(activeShareTarget.url);
  toast(ok ? "Link copied" : "Copy failed");
}

export async function nativeShareItem(): Promise<void> {
  if (!activeShareTarget || typeof navigator.share !== "function") return;
  try {
    await navigator.share({
      title: activeShareTarget.title,
      url: activeShareTarget.url,
    });
  } catch (err) {
    // User cancelling share sheet is expected — don't show an error toast
    if (err instanceof Error && err.name === "AbortError") return;
    await copyShareUrl();
  }
}

export async function sendSharePush(member: string): Promise<void> {
  if (!activeShareTarget || !member) return;
  const note = maybeInputEl("share-note")?.value.trim() || "";
  const statusEl = maybeById("share-status");
  if (statusEl) {
    statusEl.textContent = `Sending notification to ${member}…`;
    statusEl.style.color = "var(--muted)";
    statusEl.style.display = "block";
  }
  try {
    const res = await api<PushShareResponse>("/api/push/share", {
      method: "POST",
      body: JSON.stringify({
        kind: activeShareTarget.kind,
        id: activeShareTarget.id,
        target_scope: member,
        actor: app.activeUser || "",
        note,
      }),
    });
    const sent = Number(res.sent || 0);
    const matched = Number(res.matched_devices || 0);
    if (sent > 0) {
      toast(`Sent to ${member}`);
      if (statusEl) {
        statusEl.textContent = `Sent to ${member} — tapping the notification opens this right in the app.`;
        statusEl.style.color = "var(--ok)";
      }
      const noteInput = maybeInputEl("share-note");
      if (noteInput) noteInput.value = "";
    } else if (matched === 0) {
      const msg = `${member} doesn't have push alerts enabled yet — copy or share the link instead.`;
      if (statusEl) {
        statusEl.textContent = msg;
        statusEl.style.color = "var(--warn-text)";
      }
      toast(`${member} has no push device yet`);
    } else {
      const msg = `Could not deliver notification to ${member}. Try copying the link instead.`;
      if (statusEl) {
        statusEl.textContent = msg;
        statusEl.style.color = "var(--danger)";
      }
      toast("Push delivery failed");
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Could not send notification.";
    if (statusEl) {
      statusEl.textContent = msg;
      statusEl.style.color = "var(--danger)";
    }
    toast(msg);
  }
}

export function openExportFromShareModal(): void {
  if (!activeShareTarget || activeShareTarget.kind !== "project") return;
  const pid = activeShareTarget.id;
  closeShareModal();
  openExportModal(pid);
}

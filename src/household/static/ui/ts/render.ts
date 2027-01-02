/** Main dashboard renderer, task/project cards, filter bar, search scoring, and tab navigation. */

import { syncInlineQuickAdd } from "./actions";
import { byId, maybeById, maybeInputEl } from "./dom";
import {
  blockerDeadEndWaiveBtn,
  blockerLabelHtml,
  blockerStateNoteHtml,
  blockerTypeIcon,
  cardPriorityClass,
  checklistBadge,
  collectTagsFromTasks,
  constraintWarningBadge,
  dueBadge,
  dueDayDiff,
  escapeHtml,
  getTaskTags,
  idTag,
  normalizeTagSlug,
  notesPreviewLine,
  otherScopeBadge,
  rearmEmailBadge,
  reminderBadge,
  repeatBadge,
  sharedTitleIcon,
  tagBadgesHtml,
  unblocksBadge,
} from "./format";
import type { TagCount } from "./format";
import { pushNavState, replaceNavState } from "./history";
import {
  getProjectCounts,
  isProjectInferredBlocked,
  type ProjectTaskCounts,
  sortProjects,
} from "./projects";
import {
  app,
  defaultFilterState,
  getConfiguredMembers,
  getSharedScopeName,
  getViewerPresence,
  hasActiveFilter,
  placeLabel,
  toast,
} from "./state";
import { applyOutboxToView } from "./sync";
import type { Project, Task } from "./types";

type CardState = "next" | "blocked" | "on_hold" | "done";

interface SearchField {
  text: string;
  weight: number;
  isTitle: boolean;
  isId?: boolean;
}

interface SearchScore {
  score: number;
  snippet: string;
}

interface DueInfo {
  ymd: string;
  dt: Date;
  dayDiff: number;
}

export function sortBlockedTasks(tasks: Task[]): Task[] {
  const blockerKey = (t: Task): { rank: number; unlockKey: string } => {
    const active = (t.blockers || []).filter((b) => !b.is_satisfied && b.status !== "satisfied");
    const list = active.length ? active : t.blockers || [];
    let hasTask = false;
    let hasEmail = false;
    let latestUnlock = "";
    for (const b of list) {
      const dt = String(b.dep_type || "").toLowerCase();
      if (dt === "task") {
        hasTask = true;
      } else if (dt === "email" || dt === "external") {
        hasEmail = true;
      } else if (dt === "date" || dt === "defer") {
        const u = String(b.unlock_at || "").trim();
        if (u && (!latestUnlock || u > latestUnlock)) {
          latestUnlock = u;
        }
      }
    }
    if (hasTask) return { rank: 0, unlockKey: "" };
    if (hasEmail) return { rank: 1, unlockKey: "" };
    if (latestUnlock) return { rank: 2, unlockKey: latestUnlock };
    return { rank: 3, unlockKey: "" };
  };

  return tasks
    .map((task, idx) => ({ task, idx, key: blockerKey(task) }))
    .sort((a, b) => {
      if (a.key.rank !== b.key.rank) return a.key.rank - b.key.rank;
      if (a.key.rank === 2 && a.key.unlockKey !== b.key.unlockKey) {
        return a.key.unlockKey.localeCompare(b.key.unlockKey);
      }
      return a.idx - b.idx;
    })
    .map((entry) => entry.task);
}

interface UpcomingEntry {
  task: Task;
  state: CardState;
  due: DueInfo;
}

let gmailAuthDetailsOpen = false;

export function toggleGmailAuthDetails(): void {
  gmailAuthDetailsOpen = !gmailAuthDetailsOpen;
  renderGmailAuthBanner();
}

export async function copyGmailAuthCmd(cmd: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(cmd);
    toast("Copied reconnect command");
  } catch {
    toast(cmd);
  }
}

export function renderGmailAuthBanner(): void {
  const banner = maybeById("gmail-auth-banner");
  const errors = app.stateCache.gmailAuthErrors || [];
  const rawWarnings = app.stateCache.systemWarnings;
  const activeUserLow = (app.activeUser || "").toLowerCase();
  const warnings = (
    Array.isArray(rawWarnings) && rawWarnings.length > 0
      ? rawWarnings
      : errors.map((e) => ({
          key: e.member && e.member !== "Household" ? `gmail_auth:${e.member.toLowerCase()}` : "gmail_auth",
          kind: "gmail_auth",
          severity: "warning",
          member: e.member,
          scope: e.member,
          visible_to: undefined as string[] | undefined,
          title: `Gmail disconnected (${e.member})`,
          message:
            (e.blocked_count || 0) > 0
              ? `${e.blocked_count} email-blocked task${e.blocked_count === 1 ? "" : "s"} can't auto-unblock until reconnected.`
              : "Email blocker checks can't run until reconnected.",
          detail: e.error,
          since: e.since,
          blocked_count: e.blocked_count || 0,
          command: e.member && e.member !== "Household" ? `hh gmail auth --member ${e.member}` : "hh gmail auth",
          acknowledged: false,
          task_id: null,
          task_title: null,
        }))
  ).filter((w) => {
    if (!activeUserLow || !Array.isArray(w.visible_to) || !w.visible_to.length) return true;
    return w.visible_to.some((v) => v.toLowerCase() === activeUserLow);
  });
  if (banner) {
    if (!warnings.length) {
      banner.className = "gmail-auth-banner";
      banner.style.display = "none";
      banner.innerHTML = "";
    } else {
      const hasUnacked = warnings.some((w) => !w.acknowledged);
      banner.className = hasUnacked ? "gmail-auth-banner" : "gmail-auth-banner is-compact";
      const itemsHtml = warnings
        .map((w) => {
          const safeKey = escapeHtml(w.key);
          const safeCmdAttr = escapeHtml(w.command || "").replace(/'/g, "&#39;");
          const detailsHeading =
            w.kind === "gmail_auth"
              ? "Re-authorize on the Household server:"
              : "Run on the Household server:";
          const detailsBlock =
            gmailAuthDetailsOpen && w.command
              ? `<div class="gmail-auth-details">
                  <div>${detailsHeading}</div>
                  ${w.detail && w.kind !== "gmail_auth" ? `<div style="opacity:0.9;word-break:break-word;">${escapeHtml(w.detail)}</div>` : ""}
                  <div class="gmail-auth-cmd-row">
                    <span style="font-weight:600;">${escapeHtml(w.member)}:</span>
                    <code class="gmail-auth-cmd">${escapeHtml(w.command)}</code>
                    <button type="button" class="mini-btn" style="padding:3px 8px;font-size:11px;" data-action="copy-gmail-auth-cmd" data-cmd="${safeCmdAttr}">Copy</button>
                  </div>
                </div>`
              : "";
          if (w.acknowledged) {
            const safeTaskId = escapeHtml(w.task_id || "");
            const trackedLabel = w.task_title ? `Tracked: ${w.task_title}` : "Tracked as task";
            return `<div class="system-warning-pill-row">
              <button type="button" class="system-warning-pill" data-action="open-warning-task" data-id="${safeTaskId}" title="${escapeHtml(w.message)}">
                <span class="system-warning-pill-dot" aria-hidden="true"></span>
                <span><strong>${escapeHtml(w.title)}</strong> · ${escapeHtml(trackedLabel)}</span>
              </button>
              <button type="button" class="mini-btn" style="padding:3px 8px;font-size:11px;white-space:nowrap;" data-action="toggle-gmail-auth-details">${gmailAuthDetailsOpen ? "Hide" : "How to fix"}</button>
            </div>${detailsBlock}`;
          }
          return `<div class="gmail-auth-banner-row">
            <span><strong>${escapeHtml(w.title)}</strong> — ${escapeHtml(w.message)}</span>
            <div class="system-warning-actions">
              <button type="button" class="mini-btn primary-warn-btn" style="padding:4px 9px;font-size:11px;white-space:nowrap;" data-action="track-system-warning" data-key="${safeKey}">Track as task</button>
              <button type="button" class="mini-btn" style="padding:4px 9px;font-size:11px;white-space:nowrap;" data-action="toggle-gmail-auth-details">${gmailAuthDetailsOpen ? "Hide" : "How to fix"}</button>
            </div>
          </div>${detailsBlock}`;
        })
        .join("");
      banner.innerHTML = `<div class="gmail-auth-banner-inner">${itemsHtml}</div>`;
      banner.style.display = "block";
    }
  }
  const inlineWarn = maybeById("b-email-auth-warn");
  if (inlineWarn) {
    const activeErr =
      errors.find((e) => e.member.toLowerCase() === app.activeUser.toLowerCase()) || errors[0] || null;
    if (!activeErr) {
      inlineWarn.style.display = "none";
      inlineWarn.textContent = "";
    } else {
      const cmd =
        activeErr.member && activeErr.member !== "Household"
          ? `hh gmail auth --member ${activeErr.member}`
          : "hh gmail auth";
      inlineWarn.innerHTML = `<strong>Gmail disconnected for ${escapeHtml(activeErr.member)}.</strong> Testing and auto-unblocking won't work until re-authorized with <code>${escapeHtml(cmd)}</code>.`;
      inlineWarn.style.display = "block";
    }
  }
}

export function render(): void {
  renderGmailAuthBanner();
  const content = byId("content");
  const { projList, nextList, blockedList, doneList } = applyOutboxToView(
    app.stateCache.projects || [],
    app.stateCache.nextActions || [],
    app.stateCache.blockedTasks || [],
    app.stateCache.completedTasks || []
  );
  const matchScope = (item: { scope?: string }): boolean => {
    const s = (item.scope || "").toLowerCase();
    const me = app.activeUser.toLowerCase();
    if (app.personalOnly) return s === me;
    return s === me || s === "shared";
  };
  const isSharedScope = (item: { scope?: string }): boolean =>
    (item.scope || "").toLowerCase() === "shared";

  function syncScopeFilterBanner(hiddenCount: number, noun: string): void {
    const banner = maybeById("scope-filter-banner");
    const textEl = maybeById("scope-filter-text");
    if (!banner || !textEl) return;
    if (!app.personalOnly || hiddenCount <= 0) {
      banner.style.display = "none";
      return;
    }
    banner.style.display = "block";
    textEl.textContent = `${hiddenCount} shared ${noun}${hiddenCount === 1 ? "" : "s"} hidden`;
  }

  function placeBadge(slug: string | null | undefined): string {
    if (!slug) return "";
    return `<span class="badge badge-neutral" title="Place requirement">📍 ${escapeHtml(placeLabel(slug))}</span>`;
  }

  function isTaskAway(t: Task): boolean {
    const req = t.effective_place || null;
    if (!req) return false;
    const entry = getViewerPresence(req);
    if (!entry) return false; // fail open when presence is unknown / never reported
    return !entry.present; // keep filtering by cached presence even while temporarily offline
  }

  function isTaskHiddenByPlace(t: Task): boolean {
    return !app.placeShowAll && isTaskAway(t);
  }

  function syncPlaceFilterBanner(awayCount: number): void {
    const banner = maybeById("place-filter-banner");
    const textEl = maybeById("place-filter-text");
    const btnEl = maybeById("place-filter-toggle-btn");
    if (!banner || !textEl || !btnEl) return;
    if (awayCount <= 0) {
      banner.style.display = "none";
      return;
    }
    banner.style.display = "block";
    if (app.placeShowAll) {
      textEl.textContent = `Showing ${awayCount} away task${awayCount === 1 ? "" : "s"}`;
      btnEl.textContent = "Hide";
    } else {
      textEl.textContent = `${awayCount} away task${awayCount === 1 ? "" : "s"} hidden`;
      btnEl.textContent = "Show all";
    }
  }

  function renderTaskCard(t: Task, state: CardState, { hideProject = false } = {}): string {
    const titleHtml = highlightSearchText(t.title, activeSearchTerms);
    const matchSnippet = activeSearchTerms.length ? taskSearchSnippets.get(t.id) || "" : "";
    if (state === "done") {
      return `
        <div class="card">
          <div class="card-body" data-action="open-detail" data-kind="task" data-id="${escapeHtml(t.id)}">
            <div class="card-title" style="text-decoration:line-through;color:var(--muted);">${titleHtml}${idTag(t.id)}${sharedTitleIcon(t.scope)}</div>
            ${matchSnippet ? `<div class="card-desc">${highlightSearchText(matchSnippet, activeSearchTerms)}</div>` : ""}
            <div class="meta-row">
              ${otherScopeBadge(t.scope)}
              ${!hideProject && t.project_title ? `<span class="badge badge-neutral">${escapeHtml(t.project_title)}</span>` : ""}
              ${t.completed_at ? `<span class="badge badge-neutral">Done ${escapeHtml(t.completed_at.slice(0, 10))}</span>` : ""}
              ${repeatBadge(t.recurrence)}
              ${tagBadgesHtml(t)}
              ${t._queued ? `<span class="badge badge-queued">Queued</span>` : ""}
            </div>
          </div>
          ${t._queued ? "" : `<button type="button" class="check-btn is-done" data-action="reopen-task" data-id="${escapeHtml(t.id)}" aria-label="Reopen task" title="Reopen task" aria-pressed="true"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg></button>`}
        </div>
      `;
    }
    if (state === "blocked") {
      return `
        <div class="card ${cardPriorityClass(t.effective_priority)}">
          <div class="card-body" data-action="open-detail" data-kind="task" data-id="${escapeHtml(t.id)}">
            <div class="card-title">${titleHtml}${idTag(t.id)}${sharedTitleIcon(t.scope)}${checklistBadge(t.metadata, "compact-only")}${dueBadge(t.due_at, false, "compact-only")}${unblocksBadge(t.unblocks_count, t.id)}</div>
            ${matchSnippet ? `<div class="card-desc">${highlightSearchText(matchSnippet, activeSearchTerms)}</div>` : ""}
            <div class="meta-row">
              ${placeBadge(t.effective_place)}
              ${otherScopeBadge(t.scope)}
              ${!hideProject && t.project_title ? `<span class="badge badge-neutral">${escapeHtml(t.project_title)}</span>` : ""}
              ${dueBadge(t.due_at)}
              ${constraintWarningBadge(t.constraint_warnings)}
              ${checklistBadge(t.metadata)}
              ${reminderBadge(t.remind_at, t.reminded_at)}
              ${repeatBadge(t.recurrence)}
              ${t.metadata && t.metadata.notes ? `<span class="badge badge-notes">Notes</span>` : ""}
              ${tagBadgesHtml(t)}
            </div>
            <div class="blocker-list">
              ${(t.blockers || [])
                .map(
                  (b) => `
                <div class="blocker-item">
                  <span>${blockerTypeIcon(b.dep_type)}${idTag(b.id)} ${blockerLabelHtml(b, true)}${blockerStateNoteHtml(b)}</span>
                  ${blockerDeadEndWaiveBtn(b)}
                </div>
              `
                )
                .join("")}
            </div>
          </div>
        </div>
      `;
    }
    if (state === "on_hold") {
      const previewText = notesPreviewLine(t.metadata?.notes, t.description);
      const descText = matchSnippet || previewText;
      return `
        <div class="card ${cardPriorityClass(t.effective_priority)}">
          <div class="card-body" data-action="open-detail" data-kind="task" data-id="${escapeHtml(t.id)}">
            <div class="card-title">${titleHtml}${idTag(t.id)}${sharedTitleIcon(t.scope)}${checklistBadge(t.metadata, "compact-only")}${dueBadge(t.due_at, false, "compact-only")}${unblocksBadge(t.unblocks_count, t.id)}</div>
            ${descText ? `<div class="card-desc">${highlightSearchText(descText, activeSearchTerms)}</div>` : ""}
            <div class="meta-row">
              <span class="badge badge-neutral">On hold</span>
              ${placeBadge(t.effective_place)}
              ${otherScopeBadge(t.scope)}
              ${!hideProject && t.project_title ? `<span class="badge badge-neutral">${escapeHtml(t.project_title)}</span>` : ""}
              ${dueBadge(t.due_at)}
              ${constraintWarningBadge(t.constraint_warnings)}
              ${checklistBadge(t.metadata)}
              ${reminderBadge(t.remind_at, t.reminded_at)}
              ${repeatBadge(t.recurrence)}
              ${t.metadata && t.metadata.notes ? `<span class="badge badge-notes">Notes</span>` : ""}
              ${tagBadgesHtml(t)}
              ${t._queued ? `<span class="badge badge-queued">Queued</span>` : ""}
            </div>
          </div>
        </div>
      `;
    }
    const previewText = notesPreviewLine(t.metadata?.notes, t.description);
    const descText = matchSnippet || previewText;
    return `
      <div class="card ${cardPriorityClass(t.effective_priority)}">
        <div class="card-body" data-action="open-detail" data-kind="task" data-id="${escapeHtml(t.id)}">
          <div class="card-title">${titleHtml}${idTag(t.id)}${sharedTitleIcon(t.scope)}${checklistBadge(t.metadata, "compact-only")}${dueBadge(t.due_at, false, "compact-only")}${unblocksBadge(t.unblocks_count, t.id)}</div>
          ${descText ? `<div class="card-desc">${highlightSearchText(descText, activeSearchTerms)}</div>` : ""}
          <div class="meta-row">
            ${placeBadge(t.effective_place)}
            ${otherScopeBadge(t.scope)}
            ${!hideProject && t.project_title ? `<span class="badge badge-neutral">${escapeHtml(t.project_title)}</span>` : ""}
            ${dueBadge(t.due_at)}
            ${constraintWarningBadge(t.constraint_warnings)}
            ${checklistBadge(t.metadata)}
            ${reminderBadge(t.remind_at, t.reminded_at)}
            ${repeatBadge(t.recurrence)}
            ${rearmEmailBadge(t)}
            ${t.metadata && t.metadata.notes ? `<span class="badge badge-notes">Notes</span>` : ""}
            ${tagBadgesHtml(t)}
            ${t._queued ? `<span class="badge badge-queued">Queued</span>` : ""}
          </div>
        </div>
        ${t._queued ? "" : `<button type="button" class="check-btn" data-action="complete-task" data-id="${escapeHtml(t.id)}" aria-label="Mark done" title="Mark done" aria-pressed="false"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg></button>`}
      </div>
    `;
  }

  function renderGroupedTaskList({
    next = [],
    blocked = [],
    onHold = [],
    done = [],
    hideProject = false,
    emptyText = "No tasks.",
  }: {
    next?: Task[];
    blocked?: Task[];
    onHold?: Task[];
    done?: Task[];
    hideProject?: boolean;
    emptyText?: string;
  }): string {
    const groups: Array<{ title: string; state: CardState; items: Task[] }> = [
      { title: "Next", state: "next" as CardState, items: next },
      { title: "Blocked", state: "blocked" as CardState, items: sortBlockedTasks(blocked) },
      { title: "On Hold", state: "on_hold" as CardState, items: onHold },
      { title: "Completed", state: "done" as CardState, items: done },
    ].filter((g) => g.items.length > 0);
    if (!groups.length) {
      return `<div class="empty">${emptyText}</div>`;
    }
    if (groups.length === 1) {
      const g = groups[0];
      return g.items.map((t) => renderTaskCard(t, g.state, { hideProject })).join("");
    }
    return groups
      .map(
        (g) =>
          `<div class="proj-section-title">${g.title} (${g.items.length})</div>` +
          g.items.map((t) => renderTaskCard(t, g.state, { hideProject })).join("")
      )
      .join("");
  }

  function renderUpcomingTaskList({
    next = [],
    blocked = [],
    done = [],
    hideProject = false,
  }: {
    next?: Task[];
    blocked?: Task[];
    done?: Task[];
    hideProject?: boolean;
  }): string {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const todayYear = now.getFullYear();
    const prioRank: Record<string, number> = { high: 0, medium: 1, low: 2 };
    const stateRank: Record<CardState, number> = { next: 0, blocked: 1, on_hold: 2, done: 3 };

    const parseDue = (raw: string | null | undefined): DueInfo | null => {
      if (!raw) return null;
      const ymd = String(raw).trim().slice(0, 10);
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
      if (!m) return null;
      const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      const dayDiff = Math.round((dt.getTime() - todayStart.getTime()) / 86400000);
      return { ymd, dt, dayDiff };
    };

    const entries: UpcomingEntry[] = [];
    const buckets: Array<[CardState, Task[]]> = [
      ["next", next],
      ["blocked", blocked],
      ["done", done],
    ];
    for (const [state, list] of buckets) {
      for (const t of list) {
        const due = parseDue(t.due_at);
        if (!due) continue;
        entries.push({ task: t, state, due });
      }
    }

    const sortEntries = (arr: UpcomingEntry[]): UpcomingEntry[] =>
      arr.sort((a, b) => {
        if (a.due.ymd !== b.due.ymd) return a.due.ymd.localeCompare(b.due.ymd);
        if (stateRank[a.state] !== stateRank[b.state]) return stateRank[a.state] - stateRank[b.state];
        const pa = prioRank[a.task.effective_priority || a.task.priority || "medium"] ?? 1;
        const pb = prioRank[b.task.effective_priority || b.task.priority || "medium"] ?? 1;
        if (pa !== pb) return pa - pb;
        const wa = a.task.priority_warning ? 0 : 1;
        const wb = b.task.priority_warning ? 0 : 1;
        if (wa !== wb) return wa - wb;
        return (a.task.title || "").localeCompare(b.task.title || "");
      });

    const fmtDayLabel = (due: DueInfo): string => {
      if (due.dayDiff === 0) return "Today";
      if (due.dayDiff === 1) return "Tomorrow";
      const opts: Intl.DateTimeFormatOptions =
        due.dt.getFullYear() === todayYear
          ? { weekday: "short", month: "short", day: "numeric" }
          : { weekday: "short", month: "short", day: "numeric", year: "numeric" };
      return due.dt.toLocaleDateString(undefined, opts);
    };

    const groupByDay = (list: UpcomingEntry[]): Array<{ label: string; items: UpcomingEntry[] }> => {
      const map = new Map<string, { label: string; items: UpcomingEntry[] }>();
      for (const entry of sortEntries(list)) {
        let bucket = map.get(entry.due.ymd);
        if (!bucket) {
          bucket = { label: fmtDayLabel(entry.due), items: [] };
          map.set(entry.due.ymd, bucket);
        }
        bucket.items.push(entry);
      }
      return Array.from(map.values());
    };

    const overdue = sortEntries(entries.filter((e) => e.due.dayDiff < 0));
    const within7 = entries.filter((e) => e.due.dayDiff >= 0 && e.due.dayDiff <= 7);
    const later = entries.filter((e) => e.due.dayDiff > 7);

    const sections: string[] = [];
    if (overdue.length) {
      sections.push(
        `<div class="proj-section-title overdue">Overdue (${overdue.length})</div>` +
          overdue.map((e) => renderTaskCard(e.task, e.state, { hideProject })).join("")
      );
    }
    for (const g of groupByDay(within7)) {
      sections.push(
        `<div class="proj-section-title">${escapeHtml(g.label)} (${g.items.length})</div>` +
          g.items.map((e) => renderTaskCard(e.task, e.state, { hideProject })).join("")
      );
    }

    let html = sections.length ? sections.join("") : `<div class="empty">Nothing due in the next 7 days.</div>`;

    if (later.length) {
      const caret = app.filterState.showLater ? "▾" : "▸";
      html += `<button type="button" class="later-toggle-btn" data-action="toggle-filter-show-later">${caret} Later (${later.length})</button>`;
      if (app.filterState.showLater) {
        html += groupByDay(later)
          .map(
            (g) =>
              `<div class="proj-section-title">${escapeHtml(g.label)} (${g.items.length})</div>` +
              g.items.map((e) => renderTaskCard(e.task, e.state, { hideProject })).join("")
          )
          .join("");
      }
    }
    return html;
  }

  const rawQuery = app.filterState.query.trim();
  const rawTokens = rawQuery.toLowerCase().split(/\s+/).filter(Boolean);
  const searchGroups = parseSearchQuery(rawQuery);
  const activeSearchTerms = flattenSearchTerms(searchGroups);
  const taskSearchSnippets = new Map<string, string>();
  const activeProj = app.filterState.projectId
    ? projList.find((p) => p.id === app.filterState.projectId) || null
    : null;
  if (app.filterState.projectId && !activeProj) {
    app.filterState.projectId = null;
    replaceNavState();
  }

  const matchSearchScope = (item: { scope?: string }): boolean => {
    const selected = app.filterState.scope;
    if (selected) {
      return (item.scope || "").toLowerCase() === selected.toLowerCase();
    }
    if (searchGroups.length > 0) return true;
    if (!activeProj) return matchScope(item);
    return !app.personalOnly || matchScope(item);
  };

  const taskMatches = (t: Task): boolean => {
    if (!matchSearchScope(t)) return false;
    if (activeProj && t.project_id !== activeProj.id) return false;
    if (app.filterState.noProject && t.project_id != null) return false;
    if (app.filterState.tags.length) {
      const tTags = getTaskTags(t);
      if (!app.filterState.tags.every((slug) => tTags.includes(slug))) return false;
    }
    if (searchGroups.length) {
      const notes = (t.metadata && t.metadata.notes) || "";
      const blockerText = (t.blockers || []).map((b) => b.description || "").join(" ");
      const checklistText =
        t.metadata && Array.isArray(t.metadata.checklist)
          ? t.metadata.checklist
              .map((item) => (item && typeof item.text === "string" ? item.text : ""))
              .filter(Boolean)
              .join(" · ")
          : "";
      const tagText = getTaskTags(t)
        .map((x) => `#${x}`)
        .join(" ");
      const res = scoreItemSearch(searchGroups, [
        { text: t.id, weight: 120, isTitle: true, isId: true },
        { text: t.title, weight: 100, isTitle: true },
        { text: tagText, weight: 95, isTitle: false },
        { text: t.project_title || "", weight: 45, isTitle: false },
        { text: t.description, weight: 50, isTitle: false },
        { text: notes, weight: 35, isTitle: false },
        { text: checklistText, weight: 32, isTitle: false },
        { text: blockerText, weight: 30, isTitle: false },
      ]);
      if (!res) return false;
      if (res.snippet) taskSearchSnippets.set(t.id, res.snippet);
    }
    return true;
  };

  const baseBlockedPool = activeProj
    ? (app.stateCache.allTasks || []).filter(
        (t) => (t.status === "todo" || t.status === "in_progress") && (t.blockers || []).length > 0 && taskMatches(t)
      )
    : blockedList.filter(taskMatches);
  const baseDonePool = doneList.filter(taskMatches);
  const visibleBlockedCount = baseBlockedPool.length;
  const visibleDoneCount = baseDonePool.length;

  const inViewScope = (t: Task): boolean =>
    activeProj ? t.project_id === activeProj.id && (!app.personalOnly || matchScope(t)) : matchScope(t);
  const tagPool = app.filterState.includeDone
    ? doneList.filter(inViewScope)
    : app.filterState.blockedOnly
      ? activeProj
        ? (app.stateCache.allTasks || []).filter(
            (t) =>
              t.project_id === activeProj.id &&
              (t.status === "todo" || t.status === "in_progress") &&
              (t.blockers || []).length > 0 &&
              (!app.personalOnly || matchScope(t))
          )
        : blockedList.filter(matchScope)
      : activeProj
        ? (app.stateCache.allTasks || []).filter(
            (t) =>
              t.project_id === activeProj.id &&
              (t.status === "todo" || t.status === "in_progress") &&
              (!app.personalOnly || matchScope(t))
          )
        : app.filterState.upcoming
          ? [...nextList.filter(matchScope), ...blockedList.filter(matchScope)]
          : nextList.filter(matchScope);
  const viewTags = collectTagsFromTasks(tagPool);
  syncSubViewHeader(activeProj);
  syncFilterBarUI(projList, visibleBlockedCount, visibleDoneCount, viewTags);

  if (hasActiveFilter()) {
    // If the user only typed "#" to browse tags with no other filters, keep showing the current tab underneath
    if (
      !app.filterState.projectId &&
      !app.filterState.noProject &&
      !app.filterState.tags.length &&
      !app.filterState.upcoming &&
      !app.filterState.blockedOnly &&
      !app.filterState.includeDone &&
      rawTokens.length === 1 &&
      rawTokens[0] === "#"
    ) {
      // Fall through to current tab while tag picker is shown in filter bar
    } else {
      const proj = activeProj;
      const allSource = proj ? app.stateCache.allTasks || [] : [];
      const fNext =
        app.filterState.includeDone || app.filterState.blockedOnly
          ? []
          : proj
            ? allSource.filter(
                (t) =>
                  (t.status === "todo" || t.status === "in_progress") &&
                  !(t.blockers || []).length &&
                  taskMatches(t)
              )
            : nextList.filter(taskMatches);
      const fBlocked = app.filterState.includeDone ? [] : baseBlockedPool;
      const fOnHold =
        app.filterState.includeDone || app.filterState.blockedOnly
          ? []
          : proj
            ? allSource.filter((t) => t.status === "on_hold" && taskMatches(t))
            : (app.stateCache.allTasks || []).filter(
                (t) =>
                  t.status !== "done" &&
                  (t.status === "on_hold" || t.effective_status === "on_hold") &&
                  taskMatches(t)
              );
      const fDone = app.filterState.includeDone ? baseDonePool : [];
      const fListItems =
        !proj &&
        !app.filterState.noProject &&
        !app.filterState.upcoming &&
        !app.filterState.blockedOnly &&
        !app.filterState.includeDone &&
        (app.filterState.tags.length > 0 || searchGroups.length > 0)
          ? (app.stateCache.allTasks || []).filter(
              (t) => t.status !== "done" && t.effective_status === "list" && taskMatches(t)
            )
          : [];
      const matchingListItemsHtml = fListItems.length
        ? `<div class="proj-section-title">Lists (${fListItems.length})</div>` +
          fListItems.map((t) => renderTaskCard(t, "next")).join("")
        : "";

      // When searching free text without a project, tag, or active view, also include matching Projects
      let matchingProjHtml = "";
      if (
        !proj &&
        !app.filterState.noProject &&
        !app.filterState.tags.length &&
        !app.filterState.upcoming &&
        !app.filterState.blockedOnly &&
        !app.filterState.includeDone &&
        searchGroups.length
      ) {
        const projSnippets = new Map<string, string>();
        const matchedProjs = projList.filter((p) => {
          if (!matchSearchScope(p)) return false;
          const notes = (p.metadata && p.metadata.notes) || "";
          const res = scoreItemSearch(searchGroups, [
            { text: p.id, weight: 120, isTitle: true, isId: true },
            { text: p.title, weight: 100, isTitle: true },
            { text: p.description, weight: 50, isTitle: false },
            { text: notes, weight: 35, isTitle: false },
          ]);
          if (!res) return false;
          if (res.snippet) projSnippets.set(p.id, res.snippet);
          return true;
        });
        if (matchedProjs.length) {
          matchingProjHtml =
            `<div class="proj-section-title">Projects (${matchedProjs.length})</div>` +
            matchedProjs
              .map((p) => {
                const isList = p.status === "list";
                const pDesc = projSnippets.get(p.id) || notesPreviewLine(p.metadata?.notes, p.description);
                return `
              <div class="card card-project ${cardPriorityClass(p.priority)}">
                <div class="proj-header-row">
                  <div class="card-body" style="cursor:pointer;" data-action="open-project-tasks" data-id="${escapeHtml(p.id)}">
                    <div class="card-title">${highlightSearchText(p.title, activeSearchTerms)}${idTag(p.id)}${sharedTitleIcon(p.scope)}</div>
                    ${pDesc ? `<div class="card-desc">${highlightSearchText(pDesc, activeSearchTerms)}</div>` : ""}
                    <div class="meta-row">
                      <span class="badge" style="background:var(--accent-soft);color:var(--accent-text);">${isList ? "List" : "Project"}</span>
                      ${otherScopeBadge(p.scope)}
                    </div>
                  </div>
                  <button class="icon-btn" type="button" style="flex-shrink:0;width:34px;height:34px;padding:0;display:inline-flex;align-items:center;justify-content:center;color:var(--muted);" data-action="open-detail" data-stop data-kind="project" data-id="${escapeHtml(p.id)}" aria-label="Edit ${isList ? "list" : "project"}" title="Edit ${isList ? "list" : "project"}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg></button>
                </div>
              </div>
            `;
              })
              .join("");
        }
      }

      const emptyMsg = app.filterState.includeDone
        ? proj || app.filterState.tags.length || searchGroups.length
          ? "No matching completed tasks."
          : "No completed tasks yet."
        : app.filterState.blockedOnly && !proj && !app.filterState.tags.length && !searchGroups.length
          ? "Nothing is currently blocked."
          : "No matching open tasks.";

      syncInlineQuickAdd(proj);

      const taskHtml = app.filterState.upcoming
        ? renderUpcomingTaskList({
            next: fNext,
            blocked: fBlocked,
            done: fDone,
            hideProject: Boolean(proj) || app.filterState.noProject,
          })
        : renderGroupedTaskList({
            next: fNext,
            blocked: fBlocked,
            onHold: fOnHold,
            done: fDone,
            hideProject: Boolean(proj) || app.filterState.noProject,
            emptyText: matchingProjHtml || matchingListItemsHtml ? "" : emptyMsg,
          });
      const hiddenSharedCount = !app.personalOnly
        ? 0
        : proj
          ? allSource.filter((t) => {
              if (t.project_id !== proj.id || !isSharedScope(t)) return false;
              if (app.filterState.includeDone) return t.status === "done";
              if (app.filterState.blockedOnly)
                return (t.status === "todo" || t.status === "in_progress") && (t.blockers || []).length > 0;
              return t.status === "todo" || t.status === "in_progress";
            }).length
          : app.filterState.includeDone
            ? doneList.filter(isSharedScope).length
            : app.filterState.blockedOnly
              ? blockedList.filter(isSharedScope).length
              : app.filterState.upcoming
                ? [...nextList, ...blockedList].filter(isSharedScope).length
                : nextList.filter(isSharedScope).length;
      syncScopeFilterBanner(hiddenSharedCount, "task");
      syncPlaceFilterBanner(0);
      const hasTaskMatches = fNext.length || fBlocked.length || fOnHold.length || fDone.length;
      content.innerHTML =
        matchingProjHtml +
        ((matchingProjHtml || matchingListItemsHtml) && !hasTaskMatches ? "" : taskHtml) +
        matchingListItemsHtml;
      return;
    }
  }

  syncInlineQuickAdd(null);

  if (app.activeTab === "next") {
    const scopeMatched = nextList.filter(matchScope);
    const awayCount = scopeMatched.filter(isTaskAway).length;
    const nextVisible = scopeMatched.filter((t) => !isTaskHiddenByPlace(t));
    const hiddenCount = scopeMatched.length - nextVisible.length;
    const isAtRiskBlockedTask = (t: Task): boolean => {
      const diff = dueDayDiff(t.due_at);
      if (diff === null || diff > 1) return false;
      const dueYmd = (t.due_at || "").trim().slice(0, 10);
      const activeBlockers = (t.blockers || []).filter(
        (b) => !b.is_satisfied && b.status !== "satisfied"
      );
      if (!activeBlockers.length) return false;
      return activeBlockers.some((b) => {
        const dt = String(b.dep_type || "").toLowerCase();
        if (dt === "defer" || dt === "date") {
          const unlockYmd = String(b.unlock_at || "").trim().slice(0, 10);
          // Deferred/date-blocked until on or before due date is intentional, not at risk.
          return Boolean(unlockYmd && dueYmd && unlockYmd > dueYmd);
        }
        return true;
      });
    };
    const atRiskBlocked = sortBlockedTasks(
      blockedList.filter((t) => matchScope(t) && isAtRiskBlockedTask(t))
    ).sort((a, b) => (a.due_at || "").localeCompare(b.due_at || ""));
    const atRiskHtml = atRiskBlocked.length
      ? renderAtRiskBlockedSection(
          atRiskBlocked,
          atRiskBlocked.map((t) => renderTaskCard(t, "blocked")).join("")
        )
      : "";
    syncScopeFilterBanner(app.personalOnly ? nextList.filter(isSharedScope).length : 0, "task");
    syncPlaceFilterBanner(awayCount);
    const isBrandNew = !app.isOffline && (app.stateCache.allTasks || []).length === 0 && projList.length === 0;
    if (!nextVisible.length && isBrandNew) {
      content.innerHTML = `<div class="empty">No tasks yet — tap <strong>+</strong> to get started.<div style="margin-top:10px;"><button type="button" class="mini-btn" data-action="open-help-sheet" data-slug="walkthroughs">New here? Open the 5-minute walkthrough →</button></div></div>`;
    } else if (!nextVisible.length) {
      content.innerHTML =
        atRiskHtml +
        renderGroupedTaskList({
          next: nextVisible,
          emptyText:
            hiddenCount > 0
              ? `${hiddenCount} location-restricted task${hiddenCount === 1 ? "" : "s"} hidden — tap "Show all" above.`
              : app.isOffline
                ? "Offline (no cached tasks here)."
                : "All clear! No unblocked tasks right now.",
        });
    } else if (app.nextGroupByProject) {
      // Group by project, ordered by each group's most urgent task (nextList is already
      // urgency-sorted, so first appearance wins); tasks with no project go last.
      type NextGroup = { key: string; projectId: string | null; title: string; scope?: string; items: Task[] };
      const groups = new Map<string, NextGroup>();
      for (const t of nextVisible) {
        const key = t.project_id || NO_PROJECT_GROUP_KEY;
        let g = groups.get(key);
        if (!g) {
          const proj = t.project_id ? projList.find((p) => p.id === t.project_id) : undefined;
          g = {
            key,
            projectId: t.project_id || null,
            title: t.project_id ? proj?.title || t.project_title || "Project" : "No project",
            scope: proj?.scope,
            items: [],
          };
          groups.set(key, g);
        }
        g.items.push(t);
      }
      const ordered = [...groups.values()].sort(
        (a, b) => Number(a.key === NO_PROJECT_GROUP_KEY) - Number(b.key === NO_PROJECT_GROUP_KEY)
      );
      const allCollapsed = ordered.every((g) => nextCollapsedGroups.has(g.key));
      const groupsHtml = ordered
        .map((g) => {
          const collapsed = nextCollapsedGroups.has(g.key);
          const nDue = g.items.filter((t) => {
            const diff = dueDayDiff(t.due_at);
            return diff !== null && diff <= 0;
          }).length;
          const openBtn = g.projectId
            ? `<button type="button" class="icon-btn next-group-open" data-action="open-project-tasks" data-id="${escapeHtml(g.projectId)}" aria-label="Open ${escapeHtml(g.title)}" title="Open project">›</button>`
            : "";
          return (
            `<div class="next-group-header${collapsed ? " collapsed" : ""}">` +
            `<button type="button" class="next-group-toggle" data-action="toggle-next-group-collapse" data-key="${escapeHtml(g.key)}" aria-expanded="${collapsed ? "false" : "true"}">` +
            `<span class="next-group-caret" aria-hidden="true">${collapsed ? "▸" : "▾"}</span>` +
            `<span class="next-group-title">${escapeHtml(g.title)}${g.projectId ? sharedTitleIcon(g.scope || "") : ""}</span>` +
            (nDue ? `<span class="badge badge-warn">${nDue} due</span>` : "") +
            `<span class="next-group-count">${g.items.length}</span>` +
            `</button>` +
            openBtn +
            `</div>` +
            (collapsed ? "" : g.items.map((t) => renderTaskCard(t, "next", { hideProject: true })).join(""))
          );
        })
        .join("");
      content.innerHTML = renderNextToolbar(allCollapsed) + atRiskHtml + groupsHtml;
    } else {
      const urgent: Task[] = [];
      const rest: Task[] = [];
      for (const t of nextVisible) {
        const diff = dueDayDiff(t.due_at);
        if (diff !== null && diff <= 0) {
          urgent.push(t);
        } else {
          rest.push(t);
        }
      }
      if (!urgent.length) {
        content.innerHTML =
          renderNextToolbar() + atRiskHtml + nextVisible.map((t) => renderTaskCard(t, "next")).join("");
      } else {
        urgent.sort((a, b) => (a.due_at || "").localeCompare(b.due_at || ""));
        const hasOverdue = urgent.some((t) => (dueDayDiff(t.due_at) ?? 0) < 0);
        const hasToday = urgent.some((t) => dueDayDiff(t.due_at) === 0);
        const urgentTitle =
          hasOverdue && hasToday ? "Overdue & Due Today" : hasOverdue ? "Overdue" : "Due Today";
        content.innerHTML =
          renderNextToolbar() +
          `<div class="proj-section-title overdue">${urgentTitle} (${urgent.length})</div>` +
          urgent.map((t) => renderTaskCard(t, "next")).join("") +
          atRiskHtml +
          (rest.length
            ? `<div class="proj-section-title">Next (${rest.length})</div>` +
              rest.map((t) => renderTaskCard(t, "next")).join("")
            : "");
      }
    }
  } else {
    // Browse: quick views, Lists, then Projects by status.
    const hiddenSharedCount = app.personalOnly ? projList.filter((p) => isSharedScope(p)).length : 0;
    syncScopeFilterBanner(hiddenSharedCount, "project");
    syncPlaceFilterBanner(0);
    const rawItems = projList.filter(matchScope);
    const allTasks = app.stateCache.allTasks || [];
    const scopedOpen = [...nextList, ...blockedList].filter(matchScope);
    const nUpcoming = scopedOpen.filter((t) => {
      const diff = dueDayDiff(t.due_at);
      return diff !== null && diff <= 7;
    }).length;
    const nBlocked = blockedList.filter(matchScope).length;
    const nNoProject = scopedOpen.filter((t) => !t.project_id).length;
    const nDone = doneList.filter(matchScope).length;
    const viewTile = (view: string, label: string, count: number | null): string =>
      `<button type="button" class="browse-view-btn" data-action="open-browse-view" data-view="${view}">` +
      `<span class="browse-view-label">${label}</span>` +
      (count !== null ? `<span class="browse-view-count">${count}</span>` : "") +
      `</button>`;
    const viewsHtml =
      `<div class="browse-views">` +
      viewTile("upcoming", "Upcoming", nUpcoming) +
      viewTile("blocked", "Blocked", nBlocked) +
      viewTile("no-project", "No project", nNoProject) +
      viewTile("done", "Done", nDone) +
      `</div>`;
    const hasStandaloneOnHold = allTasks.some((t) => !t.project_id && t.status === "on_hold" && matchScope(t));
    if (!rawItems.length && !hasStandaloneOnHold) {
      content.innerHTML =
        viewsHtml + `<div class="empty">No projects or lists yet. Tap <strong>+</strong> to create one.</div>`;
      return;
    }
    const items = sortProjects(rawItems, allTasks);
    const canFlagEmpty = Boolean(app.stateCache.lastSyncedAt);
    const countsById = new Map<string, ProjectTaskCounts>();
    for (const p of items) {
      const projTasks = allTasks.filter((t) => t.project_id === p.id && (!app.personalOnly || matchScope(t)));
      countsById.set(p.id, getProjectCounts(projTasks));
    }
    const getProjCounts = (p: Project): ProjectTaskCounts =>
      countsById.get(p.id) || { nNext: 0, nBlocked: 0, nOnHold: 0, nDone: 0 };
    const renderProjectCard = (p: Project): string => {
      const { nNext, nBlocked, nOnHold, nDone } = getProjCounts(p);
      const isList = p.status === "list";
      const isEmptyActive =
        canFlagEmpty && p.status === "active" && !p._queued && nNext === 0 && nBlocked === 0 && nOnHold === 0;
      const countParts: string[] = [];
      if (nNext)
        countParts.push(
          `${nNext} ${isList ? (nNext === 1 ? "item" : "items") : p.status === "active" ? "next" : "open"}`
        );
      if (nBlocked) countParts.push(`${nBlocked} blocked`);
      if (nOnHold) countParts.push(`${nOnHold} on hold`);
      if (!countParts.length && nDone) {
        countParts.push(isEmptyActive ? `All done · ${nDone}` : `${nDone} done`);
      }
      if (!countParts.length) {
        countParts.push(isEmptyActive ? "Empty" : isList ? "0 items" : "0 tasks");
      }
      const countBadgeClass = isEmptyActive ? "badge-warn" : "badge-neutral";
      const cardAttrs = p._queued
        ? `data-action="open-detail" data-kind="project" data-id="${escapeHtml(p.id)}"`
        : `data-action="open-project-tasks" data-id="${escapeHtml(p.id)}"`;
      return `
      <div class="card card-project ${cardPriorityClass(p.priority)}">
        <div class="proj-header-row">
          <div class="card-body" ${cardAttrs}>
            <div class="card-title">${escapeHtml(p.title)}${idTag(p.id)}${sharedTitleIcon(p.scope)}<span class="badge ${countBadgeClass} compact-only">${escapeHtml(countParts.join(" · "))}</span></div>
            ${notesPreviewLine(p.metadata?.notes, p.description) ? `<div class="card-desc">${escapeHtml(notesPreviewLine(p.metadata?.notes, p.description))}</div>` : ""}
            <div class="meta-row">
              ${isList ? `<span class="badge" style="background:var(--accent-soft);color:var(--accent-text);">List</span>` : ""}
              ${p.status === "completed" ? `<span class="badge badge-neutral">Completed</span>` : ""}
              ${dueBadge(p.due_at)}
              ${repeatBadge(p.recurrence)}
              ${placeBadge(p.place)}
              ${otherScopeBadge(p.scope)}
              <span class="badge ${countBadgeClass}">${escapeHtml(countParts.join(" · "))}</span>
              ${(p.tags || []).map((slug) => `<button type="button" class="badge badge-tag" data-action="open-tag-view" data-stop data-tag="${escapeHtml(slug)}">#${escapeHtml(slug)}</button>`).join("")}
              ${p.metadata && p.metadata.notes ? `<span class="badge badge-notes">Notes</span>` : ""}
              ${p._queued ? `<span class="badge badge-queued">Queued</span>` : ""}
            </div>
          </div>
          <button class="icon-btn" type="button" style="flex-shrink:0;width:34px;height:34px;padding:0;display:inline-flex;align-items:center;justify-content:center;color:var(--muted);" data-action="open-detail" data-stop data-kind="project" data-id="${escapeHtml(p.id)}" aria-label="Edit ${isList ? "list" : "project"}" title="Edit ${isList ? "list" : "project"}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg></button>
        </div>
      </div>
    `;
    };

    const blockedProjs = items.filter((p) => isProjectInferredBlocked(p, getProjCounts(p)));
    const activeProjs = items.filter((p) => p.status === "active" && !isProjectInferredBlocked(p, getProjCounts(p)));
    const listProjs = items.filter((p) => p.status === "list");
    const onHoldProjs = items.filter((p) => p.status === "on_hold");
    const completedProjs = items.filter((p) => p.status === "completed");
    const emptyActiveProjs = canFlagEmpty
      ? activeProjs.filter((p) => {
          if (p._queued) return false;
          const { nNext, nBlocked, nOnHold } = getProjCounts(p);
          return nNext === 0 && nBlocked === 0 && nOnHold === 0;
        })
      : [];
    const standaloneOnHoldTasks = allTasks.filter(
      (t) => !t.project_id && t.status === "on_hold" && matchScope(t)
    );
    const sections: string[] = [viewsHtml];
    if (listProjs.length) {
      sections.push(
        `<div class="proj-section-title">Lists (${listProjs.length})</div>` + listProjs.map(renderProjectCard).join("")
      );
    }
    if (emptyActiveProjs.length) {
      const idsAttr = escapeHtml(emptyActiveProjs.map((p) => p.id).join(","));
      const bannerText =
        emptyActiveProjs.length === 1
          ? `1 active project has no open tasks.`
          : `${emptyActiveProjs.length} active projects have no open tasks.`;
      sections.push(
        `<div class="empty-proj-banner"><span>${bannerText}</span><button type="button" class="mini-btn" data-action="open-cleanup-empty-projects" data-ids="${idsAttr}">Clean up</button></div>`
      );
    }
    if (activeProjs.length) {
      sections.push(
        `<div class="proj-section-title">Active Projects (${activeProjs.length})</div>` +
          activeProjs.map(renderProjectCard).join("")
      );
    }
    if (blockedProjs.length) {
      sections.push(
        `<div class="proj-section-title">Blocked (${blockedProjs.length})</div>` +
          blockedProjs.map(renderProjectCard).join("")
      );
    }
    if (onHoldProjs.length || standaloneOnHoldTasks.length) {
      const onHoldTotal = onHoldProjs.length + standaloneOnHoldTasks.length;
      sections.push(
        `<div class="proj-section-title">On Hold (${onHoldTotal})</div>` +
          onHoldProjs.map(renderProjectCard).join("") +
          standaloneOnHoldTasks.map((t) => renderTaskCard(t, "on_hold", { hideProject: true })).join("")
      );
    }
    if (completedProjs.length) {
      const toggleLabel = showCompletedProjects
        ? `Hide completed (${completedProjs.length})`
        : `Show completed (${completedProjs.length})`;
      sections.push(
        `<div class="proj-section-title" style="display:flex;align-items:center;justify-content:space-between;gap:8px;">` +
          `<span>Completed (${completedProjs.length})</span>` +
          `<button type="button" class="mini-btn" data-action="toggle-show-completed-projects">${toggleLabel}</button>` +
          `</div>` +
          (showCompletedProjects ? completedProjs.map(renderProjectCard).join("") : "")
      );
    }
    content.innerHTML = sections.join("");
  }
}

function hasSearchFilter(): boolean {
  return Boolean(app.filterState.query.trim() || app.filterState.tags.length > 0 || app.filterState.scope);
}

function hasSubView(): boolean {
  if (
    app.filterState.projectId ||
    app.filterState.upcoming ||
    app.filterState.blockedOnly ||
    app.filterState.noProject
  ) {
    return true;
  }
  return Boolean(app.filterState.includeDone && !app.filterState.open && !hasSearchFilter());
}

function syncSubViewHeader(activeProj: Project | null): void {
  const el = maybeById("subview-header");
  if (!el) return;
  if (!hasSubView()) {
    el.style.display = "none";
    el.innerHTML = "";
    return;
  }
  const backLabel = app.activeTab === "browse" ? "Browse" : "Next";
  let titleHtml = "";
  let rightHtml = "";
  if (activeProj) {
    const isList = activeProj.status === "list";
    titleHtml = `${escapeHtml(activeProj.title)}${idTag(activeProj.id)}${sharedTitleIcon(activeProj.scope)}`;
    rightHtml =
      `<div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">` +
      `<button class="icon-btn subview-edit-btn" type="button" data-action="open-export" data-id="${escapeHtml(activeProj.id)}" aria-label="Share ${isList ? "list" : "project"}" title="Share / export Markdown"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg></button>` +
      `<button class="icon-btn subview-edit-btn" type="button" data-action="open-detail" data-kind="project" data-id="${escapeHtml(activeProj.id)}" aria-label="Edit ${isList ? "list" : "project"}" title="Edit ${isList ? "list" : "project"}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg></button>` +
      `</div>`;
  } else if (app.filterState.upcoming) {
    titleHtml = "Upcoming";
  } else if (app.filterState.blockedOnly) {
    titleHtml = "Blocked";
  } else if (app.filterState.noProject) {
    titleHtml = "No project";
  } else if (app.filterState.includeDone) {
    titleHtml = "Done";
  }
  el.innerHTML =
    `<button type="button" class="subview-back-btn" data-action="exit-subview" aria-label="Back to ${backLabel}">` +
    `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>` +
    `<span>${backLabel}</span>` +
    `</button>` +
    `<div class="subview-title">${titleHtml}</div>` +
    rightHtml;
  el.style.display = "flex";
}

export function syncFilterBarUI(
  projList: Project[] = app.stateCache.projects || [],
  blockedCount = 0,
  doneCount = 0,
  viewTags: TagCount[] = []
): void {
  const bar = maybeById("filter-bar");
  const chips = maybeById("filter-chips");
  const inp = maybeInputEl("filter-input");
  const actionsRow = bar ? bar.querySelector<HTMLElement>(".filter-bar-actions") : null;
  const upcomingBtn = maybeById("filter-upcoming-btn");
  const blockedBtn = maybeById("filter-blocked-btn");
  const doneBtn = maybeById("filter-done-btn");
  const noProjectBtn = maybeById("filter-no-project-btn");
  const scopePicker = maybeById("filter-scope-picker");
  const picker = maybeById("filter-tag-picker");
  if (!bar) return;

  const visible = app.filterState.open || hasSearchFilter();
  bar.classList.toggle("active", visible);
  const searchBtn = maybeById("search-btn");
  if (searchBtn) searchBtn.classList.toggle("active", visible);
  const clearBtn = maybeById("filter-clear-btn");
  if (clearBtn) clearBtn.style.display = visible ? "inline-flex" : "none";
  if (!visible) {
    if (inp && document.activeElement !== inp && inp.value !== app.filterState.query) {
      inp.value = app.filterState.query;
    }
    return;
  }

  const chipHtml: string[] = [];
  if (app.filterState.projectId && !hasSubView()) {
    const proj = projList.find((p) => p.id === app.filterState.projectId);
    const label = proj ? proj.title : app.filterState.projectId;
    chipHtml.push(
      `<button type="button" class="filter-chip" data-action="remove-project-filter" data-stop aria-label="Remove project filter" title="Tap to remove"><span>${escapeHtml(label)}${proj ? idTag(proj.id) : ""}</span><span class="filter-chip-close" aria-hidden="true">×</span></button>`
    );
  }
  if (app.filterState.scope) {
    const label = app.filterState.scope;
    chipHtml.push(
      `<button type="button" class="filter-chip" data-action="remove-scope-filter" data-stop aria-label="Remove who filter" title="Tap to remove"><span>Who: ${escapeHtml(label)}</span><span class="filter-chip-close" aria-hidden="true">×</span></button>`
    );
  }
  for (const slug of app.filterState.tags) {
    chipHtml.push(
      `<button type="button" class="filter-chip" data-action="remove-tag-filter" data-stop data-tag="${escapeHtml(slug)}" aria-label="Remove #${escapeHtml(slug)}" title="Tap to remove"><span>#${escapeHtml(slug)}</span><span class="filter-chip-close" aria-hidden="true">×</span></button>`
    );
  }
  if (chips) chips.innerHTML = chipHtml.join("");
  if (inp && document.activeElement !== inp && inp.value !== app.filterState.query) {
    inp.value = app.filterState.query;
  }
  if (upcomingBtn) {
    upcomingBtn.style.display = "";
    upcomingBtn.classList.toggle("active", Boolean(app.filterState.upcoming));
  }
  if (blockedBtn) {
    blockedBtn.textContent = blockedCount ? `Blocked (${blockedCount})` : "Blocked";
    blockedBtn.style.display = "";
    blockedBtn.classList.toggle("active", Boolean(app.filterState.blockedOnly));
  }
  if (doneBtn) {
    doneBtn.textContent = doneCount ? `Include done (${doneCount})` : "Include done";
    doneBtn.style.display = "";
    doneBtn.classList.toggle("active", Boolean(app.filterState.includeDone));
  }
  if (noProjectBtn) {
    noProjectBtn.style.display = "";
    noProjectBtn.classList.toggle("active", Boolean(app.filterState.noProject));
  }
  if (actionsRow) actionsRow.style.display = "";

  // Show Who filter pills from household config so Find can search all scopes or narrow to one
  if (scopePicker) {
    const cfgScopes = Array.isArray(app.householdConfig.scopes) ? app.householdConfig.scopes : [];
    const members = getConfiguredMembers();
    const shared = getSharedScopeName();
    const scopeOptions = cfgScopes.length ? cfgScopes : [...members, ...(shared ? [shared] : [])];
    const uniqueScopes: string[] = [];
    const seen = new Set<string>();
    for (const s of scopeOptions) {
      const clean = (s || "").trim();
      const key = clean.toLowerCase();
      if (!clean || seen.has(key)) continue;
      seen.add(key);
      uniqueScopes.push(clean);
    }
    if (uniqueScopes.length > 1) {
      const activeScope = (app.filterState.scope || "").toLowerCase();
      scopePicker.innerHTML =
        `<span style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--muted);margin-right:2px;">Who</span>` +
        `<button type="button" class="tag-sug-btn${!activeScope ? " active" : ""}" data-action="set-scope-filter" data-scope="">All</button>` +
        uniqueScopes
          .map((s) => {
            const active = activeScope === s.toLowerCase();
            return `<button type="button" class="tag-sug-btn${active ? " active" : ""}" data-action="set-scope-filter" data-scope="${escapeHtml(s)}">${escapeHtml(s)}</button>`;
          })
          .join("");
      scopePicker.classList.add("open");
    } else {
      scopePicker.classList.remove("open");
      scopePicker.innerHTML = "";
    }
  }

  // Show #tag pills matching the current view (count > 0), keeping selected tags highlighted in-place
  if (picker) {
    const tokens = app.filterState.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const hashTok = tokens.find((tok) => tok.startsWith("#"));
    const countByTag = new Map(viewTags.map((x) => [x.tag, x.count]));
    const combined = viewTags.slice();
    for (const selected of app.filterState.tags) {
      if (!countByTag.has(selected)) {
        combined.push({ tag: selected, count: 0 });
      }
    }
    let showTags: TagCount[] = [];
    if (hashTok !== undefined) {
      const prefix = normalizeTagSlug(hashTok);
      showTags = combined.filter((x) => !prefix || x.tag.includes(prefix));
    } else {
      showTags = combined.slice(0, 12);
    }
    if (showTags.length) {
      const hiddenCount = hashTok === undefined ? Math.max(0, combined.length - showTags.length) : 0;
      const moreBtn = hiddenCount
        ? `<button type="button" class="tag-sug-btn" data-action="open-tags-sheet">+${hiddenCount} more</button>`
        : "";
      const manageBtn = `<button type="button" class="tag-sug-btn" data-action="open-tags-sheet" title="Open Tag Manager">Manage</button>`;
      picker.innerHTML =
        `<span style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--muted);margin-right:2px;">Tags</span>` +
        showTags
          .map((x) => {
            const active = app.filterState.tags.includes(x.tag);
            return `<button type="button" class="tag-sug-btn${active ? " active" : ""}" data-action="toggle-tag-filter" data-tag="${escapeHtml(x.tag)}">#${escapeHtml(x.tag)} (${x.count})</button>`;
          })
          .join("") +
        moreBtn +
        manageBtn;
      picker.classList.add("open");
    } else {
      picker.classList.remove("open");
      picker.innerHTML = "";
    }
  }
}

export function onFilterFocus(): void {
  if (app.filterState.open) return;
  app.filterState.open = true;
  syncTabHighlights();
  render();
  replaceNavState();
}

export function toggleFilterBar(): void {
  if (app.filterState.open && !hasSearchFilter()) {
    app.filterState.open = false;
    syncTabHighlights();
    render();
    replaceNavState();
    return;
  }
  app.filterState.open = true;
  syncTabHighlights();
  render();
  replaceNavState();
  const inp = maybeInputEl("filter-input");
  if (inp)
    setTimeout(() => {
      inp.focus();
      inp.select();
    }, 30);
}

let filterRenderRaf: number | null = null;

export function onFilterInput(val: string): void {
  app.filterState.query = val;
  app.filterState.open = true;
  syncTabHighlights();
  replaceNavState();
  if (filterRenderRaf === null) {
    filterRenderRaf = requestAnimationFrame(() => {
      filterRenderRaf = null;
      render();
    });
  }
}

export function handleFilterInputKeydown(e: KeyboardEvent): void {
  const target = e.target as HTMLInputElement | null;
  if (e.key === "Escape") {
    e.preventDefault();
    clearAllFilters();
  } else if (e.key === "Backspace" && (!target || !target.value)) {
    if (app.filterState.tags.length) {
      app.filterState.tags.pop();
      syncTabHighlights();
      render();
      pushNavState();
    } else if (app.filterState.projectId) {
      app.filterState.projectId = null;
      syncTabHighlights();
      render();
      pushNavState();
    } else if (app.filterState.noProject) {
      app.filterState.noProject = false;
      syncTabHighlights();
      render();
      pushNavState();
    } else if (app.filterState.scope) {
      app.filterState.scope = null;
      syncTabHighlights();
      render();
      pushNavState();
    } else if (app.filterState.includeDone) {
      app.filterState.includeDone = false;
      syncTabHighlights();
      render();
      pushNavState();
    } else if (app.filterState.blockedOnly) {
      app.filterState.blockedOnly = false;
      syncTabHighlights();
      render();
      pushNavState();
    } else if (app.filterState.upcoming) {
      app.filterState.upcoming = false;
      app.filterState.showLater = false;
      syncTabHighlights();
      render();
      pushNavState();
    }
  }
}

export function toggleFilterNoProject(): void {
  const next = !app.filterState.noProject;
  app.filterState.noProject = next;
  if (next) {
    app.filterState.projectId = null;
    app.filterState.open = true;
  }
  syncTabHighlights();
  render();
  pushNavState();
}

export function toggleFilterBlocked(): void {
  const next = !app.filterState.blockedOnly;
  app.filterState.blockedOnly = next;
  if (next) {
    app.filterState.upcoming = false;
    app.filterState.showLater = false;
    app.filterState.includeDone = false;
    app.filterState.open = true;
  }
  syncTabHighlights();
  render();
  pushNavState();
}

export function toggleFilterDone(): void {
  const next = !app.filterState.includeDone;
  app.filterState.includeDone = next;
  if (next) {
    app.filterState.upcoming = false;
    app.filterState.showLater = false;
    app.filterState.blockedOnly = false;
    app.filterState.open = true;
  }
  syncTabHighlights();
  render();
  pushNavState();
}

export function toggleFilterUpcoming(): void {
  const next = !app.filterState.upcoming;
  app.filterState.upcoming = next;
  if (!next) {
    app.filterState.showLater = false;
  } else {
    app.filterState.blockedOnly = false;
    app.filterState.includeDone = false;
    app.filterState.open = true;
  }
  syncTabHighlights();
  render();
  pushNavState();
}

export function removeUpcomingFilter(): void {
  app.filterState.upcoming = false;
  app.filterState.showLater = false;
  if (!hasActiveFilter()) app.filterState.open = false;
  syncTabHighlights();
  render();
  pushNavState();
}

export function toggleFilterShowLater(): void {
  app.filterState.showLater = !app.filterState.showLater;
  render();
  replaceNavState();
}

export function removeProjectFilter(): void {
  app.filterState.projectId = null;
  if (!hasActiveFilter()) app.filterState.open = false;
  syncTabHighlights();
  render();
  pushNavState();
}

export function setScopeFilter(scope: string | null): void {
  const clean = (scope || "").trim();
  const next =
    clean && (app.filterState.scope || "").toLowerCase() !== clean.toLowerCase() ? clean : null;
  app.filterState.scope = next;
  app.filterState.open = true;
  syncTabHighlights();
  render();
  pushNavState();
}

export function removeScopeFilter(): void {
  app.filterState.scope = null;
  if (!hasActiveFilter()) app.filterState.open = false;
  syncTabHighlights();
  render();
  pushNavState();
}

export function removeTagFilter(slug: string): void {
  app.filterState.tags = app.filterState.tags.filter((t) => t !== slug);
  if (!hasActiveFilter()) app.filterState.open = false;
  syncTabHighlights();
  render();
  pushNavState();
}

export function clearAllFilters(): void {
  if ((app.filterState.open || hasSearchFilter()) && hasSubView()) {
    app.filterState.query = "";
    app.filterState.tags = [];
    app.filterState.scope = null;
    app.filterState.open = false;
  } else {
    app.filterState = defaultFilterState();
  }
  const inp = maybeInputEl("filter-input");
  if (inp) inp.value = "";
  syncTabHighlights();
  render();
  pushNavState();
}

export function exitSubView(): void {
  app.filterState = defaultFilterState();
  const inp = maybeInputEl("filter-input");
  if (inp) inp.value = "";
  syncTabHighlights();
  render();
  pushNavState();
  const sa = maybeById("scroll-area");
  if (sa) sa.scrollTop = 0;
}

/**
 * Parse a search query into OR-groups of AND-terms (lowercased, contiguous matching).
 * - Spaces separate required AND terms.
 * - Quoted strings ("water heater") match exact phrases (unclosed trailing quote is tolerated).
 * - `|` (anywhere) or exact uppercase `OR` splits alternative clauses.
 * - Standalone `#` (tag-browse trigger) is ignored.
 */
export function parseSearchQuery(rawQuery: string): string[][] {
  const input = (rawQuery || "").trim();
  if (!input) return [];
  const groups: string[][] = [[]];
  let i = 0;
  while (i < input.length) {
    while (i < input.length && /\s/.test(input[i])) i++;
    if (i >= input.length) break;
    if (input[i] === "|") {
      if (groups[groups.length - 1].length > 0) groups.push([]);
      i++;
      continue;
    }
    if (input[i] === '"') {
      i++; // skip opening quote
      const start = i;
      while (i < input.length && input[i] !== '"') i++;
      const phrase = input.slice(start, i).trim().toLowerCase();
      if (i < input.length && input[i] === '"') i++; // skip closing quote
      if (phrase && phrase !== "#") {
        groups[groups.length - 1].push(phrase);
      }
      continue;
    }
    const start = i;
    while (i < input.length && !/\s/.test(input[i]) && input[i] !== "|" && input[i] !== '"') i++;
    const rawTok = input.slice(start, i);
    if (rawTok === "OR") {
      if (groups[groups.length - 1].length > 0) groups.push([]);
      continue;
    }
    const tok = rawTok.toLowerCase();
    if (tok && tok !== "#") {
      groups[groups.length - 1].push(tok);
    }
  }
  return groups.filter((g) => g.length > 0);
}

export function flattenSearchTerms(groups: string[][]): string[] {
  const seen = new Set<string>();
  for (const g of groups) {
    for (const term of g) {
      if (term) seen.add(term);
    }
  }
  return Array.from(seen).sort((a, b) => b.length - a.length);
}

export function highlightSearchText(text: string, terms: string[]): string {
  const raw = text || "";
  if (!raw || !terms.length) return escapeHtml(raw);
  const lower = raw.toLowerCase();
  const ranges: Array<[number, number]> = [];
  for (const term of terms) {
    if (!term) continue;
    let from = 0;
    while (from <= lower.length - term.length) {
      const idx = lower.indexOf(term, from);
      if (idx === -1) break;
      ranges.push([idx, idx + term.length]);
      from = idx + term.length;
    }
  }
  if (!ranges.length) return escapeHtml(raw);
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: Array<[number, number]> = [];
  for (const [s, e] of ranges) {
    if (!merged.length || s > merged[merged.length - 1][1]) {
      merged.push([s, e]);
    } else if (e > merged[merged.length - 1][1]) {
      merged[merged.length - 1][1] = e;
    }
  }
  let out = "";
  let cursor = 0;
  for (const [s, e] of merged) {
    if (s > cursor) out += escapeHtml(raw.slice(cursor, s));
    out += `<mark class="search-hit">${escapeHtml(raw.slice(s, e))}</mark>`;
    cursor = e;
  }
  if (cursor < raw.length) out += escapeHtml(raw.slice(cursor));
  return out;
}

function scoreAndClause(terms: string[], fields: SearchField[]): SearchScore | null {
  let total = 0;
  let matchedSnippet = "";
  for (const tok of terms) {
    let best = 0;
    for (const f of fields) {
      const lower = (f.text || "").toLowerCase();
      if (!lower) continue;
      if (f.isId) {
        if ((tok.startsWith("t-") || tok.startsWith("p-")) && lower.startsWith(tok)) {
          const pts = f.weight + (lower === tok ? 25 : 0);
          if (pts > best) best = pts;
        }
        continue;
      }
      const idx = lower.indexOf(tok);
      if (idx !== -1) {
        const pts = f.weight + (idx === 0 ? 15 : 0);
        if (pts > best) {
          best = pts;
          if (!f.isTitle && !matchedSnippet) {
            const start = Math.max(0, idx - 24);
            const end = Math.min(f.text.length, idx + tok.length + 56);
            matchedSnippet =
              (start > 0 ? "…" : "") +
              f.text.slice(start, end).replace(/\s+/g, " ").trim() +
              (end < f.text.length ? "…" : "");
          }
        }
      }
    }
    if (best === 0) return null;
    total += best;
  }
  return { score: total, snippet: matchedSnippet };
}

export function scoreItemSearch(
  tokensOrGroups: string[] | string[][],
  fields: SearchField[]
): SearchScore | null {
  if (!tokensOrGroups.length) return { score: 0, snippet: "" };
  const groups: string[][] = Array.isArray(tokensOrGroups[0])
    ? (tokensOrGroups as string[][])
    : [tokensOrGroups as string[]];
  let bestScore: SearchScore | null = null;
  for (const clause of groups) {
    if (!clause.length) continue;
    const res = scoreAndClause(clause, fields);
    if (res && (!bestScore || res.score > bestScore.score)) {
      bestScore = res;
    }
  }
  return bestScore;
}

export function syncTabHighlights(): void {
  const globalSearch =
    !hasSubView() &&
    hasSearchFilter() &&
    !(
      !app.filterState.tags.length &&
      !app.filterState.scope &&
      app.filterState.query.trim() === "#"
    );
  (["next", "browse"] as const).forEach((t) => {
    const el = maybeById(`tab-${t}`);
    if (el) el.classList.toggle("active", !globalSearch && t === app.activeTab);
  });
}

export function openProjectTasks(projectId: string): void {
  app.filterState = { ...defaultFilterState(), projectId };
  const inp = maybeInputEl("filter-input");
  if (inp) inp.value = "";
  syncTabHighlights();
  render();
  pushNavState();
  const sa = maybeById("scroll-area");
  if (sa) sa.scrollTop = 0;
}

let showCompletedProjects = false;

// ---- Next view: group-by-project mode ----
const NEXT_GROUP_KEY = "hh_next_group";
const NEXT_COLLAPSED_KEY = "hh_next_collapsed";
const NO_PROJECT_GROUP_KEY = "__none__";
const AT_RISK_GROUP_KEY = "__at_risk__";
const nextCollapsedGroups: Set<string> = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(NEXT_COLLAPSED_KEY) || "[]");
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set<string>();
  }
})();

function saveNextCollapsed(): void {
  localStorage.setItem(NEXT_COLLAPSED_KEY, JSON.stringify([...nextCollapsedGroups]));
}

function renderNextToolbar(allCollapsed: boolean | null = null): string {
  const grouped = app.nextGroupByProject;
  return (
    `<div class="next-toolbar">` +
    `<div class="seg-toggle" role="group" aria-label="Next layout">` +
    `<button type="button" class="seg-btn${grouped ? "" : " active"}" data-action="set-next-group" data-mode="list" aria-pressed="${grouped ? "false" : "true"}">By Task</button>` +
    `<button type="button" class="seg-btn${grouped ? " active" : ""}" data-action="set-next-group" data-mode="project" aria-pressed="${grouped ? "true" : "false"}">By Project</button>` +
    `</div>` +
    (grouped && allCollapsed !== null
      ? `<button type="button" class="mini-btn" data-action="set-next-groups-collapsed" data-collapsed="${allCollapsed ? "false" : "true"}">${allCollapsed ? "Expand all" : "Collapse all"}</button>`
      : "") +
    `</div>`
  );
}

export function setNextGroupMode(mode: string): void {
  app.nextGroupByProject = mode === "project";
  localStorage.setItem(NEXT_GROUP_KEY, app.nextGroupByProject ? "project" : "list");
  render();
}

export function toggleNextGroupCollapse(key: string): void {
  if (!key) return;
  if (nextCollapsedGroups.has(key)) nextCollapsedGroups.delete(key);
  else nextCollapsedGroups.add(key);
  saveNextCollapsed();
  render();
}

function renderAtRiskBlockedSection(items: Task[], cardsHtml: string): string {
  if (!items.length) return "";
  const collapsed = nextCollapsedGroups.has(AT_RISK_GROUP_KEY);
  const nOverdue = items.filter((t) => (dueDayDiff(t.due_at) ?? 0) < 0).length;
  const title = nOverdue > 0 ? "At risk · blocked" : "Due soon · blocked";
  const overdueBadge =
    nOverdue > 0 ? `<span class="badge badge-due-overdue">${nOverdue} overdue</span>` : "";
  return (
    `<div class="next-at-risk">` +
    `<div class="next-group-header at-risk${collapsed ? " collapsed" : ""}">` +
    `<button type="button" class="next-group-toggle" data-action="toggle-next-group-collapse" data-key="${AT_RISK_GROUP_KEY}" aria-expanded="${collapsed ? "false" : "true"}">` +
    `<span class="next-group-caret" aria-hidden="true">${collapsed ? "▸" : "▾"}</span>` +
    `<span class="next-group-title">${title}</span>` +
    overdueBadge +
    `<span class="next-group-count">${items.length}</span>` +
    `</button>` +
    `</div>` +
    (collapsed ? "" : cardsHtml) +
    `</div>`
  );
}

export function setNextGroupsCollapsed(collapsed: boolean): void {
  const keepAtRisk = nextCollapsedGroups.has(AT_RISK_GROUP_KEY);
  nextCollapsedGroups.clear();
  if (keepAtRisk) nextCollapsedGroups.add(AT_RISK_GROUP_KEY);
  if (collapsed) {
    for (const t of app.stateCache.nextActions || []) nextCollapsedGroups.add(t.project_id || NO_PROJECT_GROUP_KEY);
  }
  saveNextCollapsed();
  render();
}

export function openBrowseView(view: string): void {
  app.filterState = defaultFilterState();
  if (view === "upcoming") app.filterState.upcoming = true;
  else if (view === "blocked") app.filterState.blockedOnly = true;
  else if (view === "done") app.filterState.includeDone = true;
  else if (view === "no-project") app.filterState.noProject = true;
  else return;
  const inp = maybeInputEl("filter-input");
  if (inp) inp.value = "";
  syncTabHighlights();
  render();
  pushNavState();
  const sa = maybeById("scroll-area");
  if (sa) sa.scrollTop = 0;
}

export function toggleShowCompletedProjects(): void {
  showCompletedProjects = !showCompletedProjects;
  render();
}

export function toggleFilterIncludeDone(checked: boolean): void {
  app.filterState.includeDone = Boolean(checked);
  render();
  replaceNavState();
}

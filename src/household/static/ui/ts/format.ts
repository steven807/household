/** Formatting, Markdown rendering, badges, tags, and recurrence/date helpers. */

import { clearBlocker, refresh } from "./actions";
import { openDetailModal } from "./detail-modal";
import { byId, inputEl, maybeById, maybeInputEl, selectEl } from "./dom";
import { pushNavState } from "./history";
import { render, syncTabHighlights } from "./render";
import { app, getConfiguredMembers, getSharedScopeName } from "./state";
import type { Dependency, Recurrence, Task, TaskMetadata } from "./types";

export function escapeHtml(str: unknown): string {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Escape a string for safe embedding inside a single-quoted JS string literal in a double-quoted HTML attribute. */
export function escapeJsAttr(str: unknown): string {
  return String(str || "")
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "\\x3c")
    .replace(/>/g, "\\x3e");
}

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

export function inferYearForMonthDay(month: number, day: number): number {
  const now = new Date();
  const y = now.getFullYear();
  const candidate = new Date(y, month - 1, day);
  const diffDays = (candidate.getTime() - now.getTime()) / 86400000;
  return diffDays < -60 ? y + 1 : y;
}

export function gcalDayLink(year: number, month: number, day: number, label: string): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  const url = `https://calendar.google.com/calendar/r/day/${year}/${month}/${day}`;
  return `<a href="${url}" target="_blank" rel="noopener noreferrer" title="Open ${year}-${pad(month)}-${pad(day)} in Google Calendar">${label}</a>`;
}

export function renderInlineMarkdown(escapedLine: string): string {
  let s = escapedLine;
  const placeholders: string[] = [];
  const stash = (html: string): string => {
    placeholders.push(html);
    return `\u0000P${placeholders.length - 1}\u0000`;
  };

  // 1. Protect inline code spans
  s = s.replace(/`([^`]+)`/g, (_, code: string) => stash(`<code>${code}</code>`));

  // 2. Explicit Markdown links [label](url)
  s = s.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+|tel:[^\s)]+)\)/g,
    (_, label: string, url: string) => stash(`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`)
  );

  // 2a. Angle-bracket autolinks <https://example.com> (input is already HTML-escaped: &lt; ... &gt;)
  s = s.replace(
    /&lt;(https?:\/\/[^\s]+?)&gt;/g,
    (_, url: string) => stash(`<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`)
  );

  // 2b. Relative Markdown doc links [label](DOC.md#optional-anchor)
  const docSlugMap: Record<string, string> = {
    "walkthroughs.md": "walkthroughs",
    "user_guide.md": "user-guide",
    "power_user.md": "power-user",
    "agent.md": "agent",
  };
  s = s.replace(
    /\[([^\]]+)\]\(([^)\s#]+\.md)(#[^)\s]*)?\)/gi,
    (_, label: string, file: string, anchor: string | undefined) => {
      const base = file.split("/").pop()?.toLowerCase() || "";
      const slug = docSlugMap[base];
      if (slug) {
        return stash(
          `<a href="#guide-${escapeHtml(slug)}" data-action="set-help-tab" data-prevent data-slug="${escapeHtml(slug)}">${label}</a>`
        );
      }
      const cleanPath = file.replace(/^\.\//, "").replace(/^\.\.\//, "");
      const repoPath = file.startsWith("../") ? cleanPath : `docs/${cleanPath}`;
      const ghUrl = `https://github.com/steven807/household/blob/main/${repoPath}${anchor || ""}`;
      return stash(`<a href="${ghUrl}" target="_blank" rel="noopener noreferrer">${label}</a>`);
    }
  );

  // 3. Bare URLs (strip trailing sentence punctuation)
  s = s.replace(/\bhttps?:\/\/[^\s<]+/g, (raw: string) => {
    const cleaned = raw.replace(/[.,;:!?)]+$/, "");
    const trail = raw.slice(cleaned.length);
    return stash(`<a href="${cleaned}" target="_blank" rel="noopener noreferrer">${cleaned}</a>`) + trail;
  });

  // 4. Bare email addresses
  s = s.replace(/\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g, (email: string) =>
    stash(`<a href="mailto:${email}">${email}</a>`)
  );

  // 5. ISO dates: YYYY-MM-DD -> Google Calendar day view
  s = s.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m: string, ys: string, ms: string, ds: string) => {
    const y = Number(ys);
    const mo = Number(ms);
    const d = Number(ds);
    return isValidCalendarDate(y, mo, d) ? stash(gcalDayLink(y, mo, d, m)) : m;
  });

  // 6. Named-month dates: "Dec 15", "December 15, 2026", "Jan. 5th" -> Google Calendar
  s = s.replace(
    /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/gi,
    (m: string, monStr: string, dayStr: string, yearStr: string | undefined) => {
      const mo = MONTH_MAP[monStr.toLowerCase()];
      const d = Number(dayStr);
      const y = yearStr ? Number(yearStr) : inferYearForMonthDay(mo, d);
      return isValidCalendarDate(y, mo, d) ? stash(gcalDayLink(y, mo, d, m)) : m;
    }
  );

  // 7. Numeric dates with year: MM/DD/YYYY or MM/DD/YY -> Google Calendar
  s = s.replace(/\b(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\b/g, (m: string, ms: string, ds: string, ys: string) => {
    const mo = Number(ms);
    const d = Number(ds);
    const y = ys.length === 2 ? 2000 + Number(ys) : Number(ys);
    return isValidCalendarDate(y, mo, d) ? stash(gcalDayLink(y, mo, d, m)) : m;
  });

  // 8. Phone numbers: (415) 555-0199, 415-555-0199, 555-0199 -> tel:
  s = s.replace(
    /(?<!\d)(\+?1[-.\s]?)?(?:\(\d{3}\)\s*|\d{3}[-.\s])\d{3}[-.\s]\d{4}\b|\b\d{3}-\d{4}\b/g,
    (phone: string) => {
      const digits = phone.replace(/[^\d+]/g, "");
      return stash(`<a href="tel:${digits}">${phone}</a>`);
    }
  );

  // 9. Bold & italics
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>");

  // 10. Restore stashed HTML
  s = s.replace(/\u0000P(\d+)\u0000/g, (_, idx: string) => placeholders[Number(idx)]);
  return s;
}

export function renderMarkdown(raw: unknown): string {
  const text = String(raw || "").replace(/\r\n/g, "\n");
  if (!text.trim()) return "";
  const escaped = escapeHtml(text);
  const blocks: string[] = [];
  const withPlaceholders = escaped.replace(/```[^\n]*\n([\s\S]*?)```/g, (_, code: string) => {
    blocks.push(`<pre><code>${code.replace(/\n$/, "")}</code></pre>`);
    return `\n\u0000B${blocks.length - 1}\u0000\n`;
  });

  const lines = withPlaceholders.split("\n");
  const out: string[] = [];
  let listTag: "ul" | "ol" | null = null;
  let paraLines: string[] = [];

  const flushPara = (): void => {
    if (!paraLines.length) return;
    out.push(`<p>${paraLines.map(renderInlineMarkdown).join("<br/>")}</p>`);
    paraLines = [];
  };
  const closeList = (): void => {
    if (!listTag) return;
    out.push(`</${listTag}>`);
    listTag = null;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    const blockMatch = trimmed.match(/^\u0000B(\d+)\u0000$/);
    if (blockMatch) {
      flushPara();
      closeList();
      out.push(blocks[Number(blockMatch[1])]);
      continue;
    }
    if (!trimmed) {
      flushPara();
      closeList();
      continue;
    }
    if (/^-{3,}$/.test(trimmed)) {
      flushPara();
      closeList();
      continue;
    }
    const bqMatch = trimmed.match(/^>\s+(.+)$/);
    if (bqMatch) {
      flushPara();
      closeList();
      out.push(`<blockquote class="md-quote">${renderInlineMarkdown(bqMatch[1])}</blockquote>`);
      continue;
    }
    const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (hMatch) {
      flushPara();
      closeList();
      const lvl = hMatch[1].length;
      out.push(`<h${lvl}>${renderInlineMarkdown(hMatch[2])}</h${lvl}>`);
      continue;
    }
    const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      flushPara();
      if (listTag !== "ul") {
        closeList();
        listTag = "ul";
        out.push("<ul>");
      }
      out.push(`<li>${renderInlineMarkdown(ulMatch[1])}</li>`);
      continue;
    }
    const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      flushPara();
      if (listTag !== "ol") {
        closeList();
        listTag = "ol";
        out.push("<ol>");
      }
      out.push(`<li>${renderInlineMarkdown(olMatch[1])}</li>`);
      continue;
    }
    closeList();
    paraLines.push(trimmed);
  }
  flushPara();
  closeList();
  return out.join("");
}

export function renderGuideDocument(markdown: string, openFirst = true): string {
  const cleaned = String(markdown || "")
    .replace(/\r\n?/g, "\n")
    .replace(/^#\s+[^\n]+\n+/, "");
  const parts = cleaned.split(/^##\s+/m);
  const introRaw = (parts[0] || "").trim();
  const sections = parts.slice(1);
  const chunks: string[] = [];
  if (introRaw) {
    chunks.push(`<div class="guide-intro md-content">${renderMarkdown(introRaw)}</div>`);
  }
  sections.forEach((sec, idx) => {
    const nlIdx = sec.indexOf("\n");
    const heading = (nlIdx >= 0 ? sec.slice(0, nlIdx) : sec).trim();
    const body = (nlIdx >= 0 ? sec.slice(nlIdx + 1) : "").trim();
    const openAttr = openFirst && idx === 0 ? " open" : "";
    chunks.push(
      `<details class="guide-section"${openAttr}>` +
        `<summary><span class="guide-summary-text">${renderInlineMarkdown(heading)}</span></summary>` +
        `<div class="guide-body md-content">${renderMarkdown(body)}</div>` +
        `</details>`
    );
  });
  return chunks.join("");
}

export function notesPreviewLine(notes?: string | null, fallbackDesc?: string | null): string {
  const raw = (notes || fallbackDesc || "").trim();
  if (!raw) return "";
  const firstLine =
    raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) || "";
  return firstLine
    .replace(/^#{1,6}\s+/, "")
    .replace(/^[-*+]\s+(?:\[[ xX]\]\s+)?/, "")
    .replace(/^\d+\.\s+/, "")
    .replace(/^>\s+/, "")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    .replace(/[*_`~]+/g, "")
    .trim();
}

export function scopeBadge(scope: string): string {
  const sharedLow = getSharedScopeName().toLowerCase();
  const s = (scope || sharedLow || "").toLowerCase();
  if (sharedLow && s === sharedLow) {
    return `<span class="badge badge-shared">${escapeHtml(scope)}</span>`;
  }
  const members = getConfiguredMembers();
  const idx = members.findIndex((m) => m.toLowerCase() === s);
  const cls = idx >= 0 ? `badge-member-${idx % 4}` : "badge-shared";
  return `<span class="badge ${cls}">${escapeHtml(scope)}</span>`;
}

export function sharedTitleIcon(scope: string): string {
  const sharedLow = getSharedScopeName().toLowerCase();
  if (!sharedLow || (scope || "").toLowerCase() !== sharedLow) return "";
  return `<span class="shared-icon" title="${escapeHtml(getSharedScopeName())}" aria-label="${escapeHtml(getSharedScopeName())}"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg></span>`;
}

export function otherScopeBadge(scope: string): string {
  const s = (scope || "").toLowerCase();
  const sharedLow = getSharedScopeName().toLowerCase();
  if (!s || (sharedLow && s === sharedLow) || s === app.activeUser.toLowerCase()) return "";
  return scopeBadge(scope);
}

export function cardPriorityClass(priority: string | null | undefined): string {
  const p = (priority || "medium").toLowerCase();
  if (p === "high") return "card-high";
  if (p === "low") return "card-low";
  return "";
}

export function priorityBadge(priority: string | null | undefined, dueEscalated = false): string {
  const p = (priority || "medium").toLowerCase();
  if (p === "high") {
    // When auto-escalated solely due to due_at, the due badge itself already communicates urgency.
    if (dueEscalated) return "";
    return `<span class="badge badge-high">High</span>`;
  }
  if (p === "low") {
    return `<span class="badge badge-low">Low</span>`;
  }
  return "";
}

export function repeatBadge(rec: Recurrence | null | undefined): string {
  if (!rec || !rec.frequency) return "";
  const iv = rec.interval || 1;
  const single: Record<string, string> = {
    daily: "Daily",
    weekly: "Weekly",
    monthly: "Monthly",
    yearly: "Yearly",
  };
  const shortUnit: Record<string, string> = { daily: "d", weekly: "wk", monthly: "mo", yearly: "yr" };
  let label =
    iv === 1 ? single[rec.frequency] || rec.frequency : `Every ${iv} ${shortUnit[rec.frequency] || rec.frequency}`;
  if (rec.mode === "after_completion") label += " · after done";
  if (rec.ends_on) {
    const endIso = rec.ends_on.slice(0, 10);
    const parts = endIso.split("-").map(Number);
    if (parts.length === 3 && !parts.some(isNaN)) {
      const d = new Date(parts[0], parts[1] - 1, parts[2]);
      const sameYear = d.getFullYear() === new Date().getFullYear();
      const fmt = d.toLocaleDateString([], sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
      label += ` · until ${fmt}`;
    } else {
      label += ` · until ${endIso}`;
    }
  }
  return `<span class="badge badge-repeat">↻ ${escapeHtml(label)}</span>`;
}

export function dueDayDiff(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const ymd = String(raw).trim().slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return null;
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dueDate = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Math.round((dueDate.getTime() - todayStart.getTime()) / 86_400_000);
}

export function dueBadge(raw: string | null | undefined, isDone = false, extraClass = ""): string {
  if (!raw) return "";
  const extra = extraClass ? ` ${extraClass}` : "";
  const ymd = String(raw).trim().slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return `<span class="badge badge-due${extra}">Due ${escapeHtml(raw)}</span>`;
  const dueDate = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const diff = dueDayDiff(ymd);
  const nowYear = new Date().getFullYear();
  const shortDate = dueDate.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(Number(m[1]) !== nowYear ? { year: "numeric" } : {}),
  });
  if (isDone || diff === null) {
    return `<span class="badge badge-due-later${extra}">Due ${escapeHtml(shortDate)}</span>`;
  }
  if (diff < 0) {
    return `<span class="badge badge-due-overdue${extra}" title="Due ${escapeHtml(ymd)}">Overdue ${-diff}d</span>`;
  }
  if (diff === 0) {
    return `<span class="badge badge-due-today${extra}" title="Due ${escapeHtml(ymd)}">Due today</span>`;
  }
  if (diff === 1) {
    return `<span class="badge badge-due-soon${extra}" title="Due ${escapeHtml(ymd)}">Due tomorrow</span>`;
  }
  if (diff <= 6) {
    const weekday = dueDate.toLocaleDateString(undefined, { weekday: "short" });
    return `<span class="badge badge-due-soon${extra}" title="Due ${escapeHtml(ymd)}">Due ${escapeHtml(weekday)}</span>`;
  }
  return `<span class="badge badge-due-later${extra}" title="Due ${escapeHtml(ymd)}">Due ${escapeHtml(shortDate)}</span>`;
}

export function reminderBadge(remindAt: string | null | undefined, remindedAt: string | null | undefined): string {
  if (!remindAt || remindedAt) return "";
  const dt = new Date(remindAt);
  if (isNaN(dt.getTime())) return "";
  const label = dt.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return `<span class="badge badge-remind">🔔 ${escapeHtml(label)}</span>`;
}

export function idTag(id: string | null | undefined): string {
  if (!id || String(id).startsWith("q-")) return "";
  return `<span class="entity-id">${escapeHtml(id)}</span>`;
}

export function constraintWarningBadge(warnings: string[] | null | undefined): string {
  if (!warnings || !warnings.length) return "";
  const hasHold = warnings.some((w) => String(w).startsWith("On hold"));
  const hasDue = warnings.some(
    (w) => !String(w).startsWith("Priority is ") && !String(w).startsWith("On hold")
  );
  const hasPrio = warnings.some((w) => String(w).startsWith("Priority is "));
  const parts: string[] = [];
  if (hasHold) parts.push("On hold");
  if (hasDue) parts.push("Due date");
  if (hasPrio) parts.push("Priority");
  const label = `⚠ ${parts.join(" & ")}`;
  return `<span class="badge badge-warn">${label}</span>`;
}

export function blockerTypeIcon(depType: string | null | undefined): string {
  const t = String(depType || "").toLowerCase();
  const map: Record<string, { icon: string; label: string }> = {
    defer: { icon: "⏳", label: "Deferred" },
    date: { icon: "📅", label: "Date blocker" },
    task: { icon: "🔗", label: "Blocked by task" },
    email: { icon: "✉️", label: "Waiting on email" },
    person: { icon: "👤", label: "Waiting on person" },
  };
  const entry = map[t] || { icon: "🚧", label: depType ? `Blocked (${depType})` : "Blocked" };
  return `<span title="${escapeHtml(entry.label)}" aria-label="${escapeHtml(entry.label)}" style="margin-right:3px;">${entry.icon}</span>`;
}

export function blockerStateNoteHtml(b: Dependency | null | undefined): string {
  if (!b) return "";
  if (b.dep_type === "email") {
    return b.metadata && b.metadata.rearm_on_complete
      ? `<span class="badge badge-neutral" style="margin-left:5px;" title="Re-arms when task is completed">↻ re-arms</span>`
      : "";
  }
  if (b.dep_type !== "task" && b.dep_type !== "project") return "";
  const notes: string[] = [];
  if (b.source === "project") {
    notes.push(`<span class="badge badge-neutral" style="margin-left:5px;">from project</span>`);
  }
  if (b.target_status === "missing") {
    notes.push(`<span class="badge badge-warn" style="margin-left:5px;">deleted</span>`);
  } else if (b.target_status === "on_hold") {
    notes.push(`<span class="badge badge-warn" style="margin-left:5px;">on hold</span>`);
  }
  if (b.dep_type === "task" && b.target_project_status === "on_hold") {
    notes.push(`<span class="badge badge-neutral" style="margin-left:5px;">project on hold</span>`);
  }
  return notes.join("");
}

export function rearmEmailBadge(t: Task | null | undefined): string {
  if (!t || !Array.isArray(t.dependencies)) return "";
  const hasRearm = t.dependencies.some(
    (d) => d.dep_type === "email" && d.metadata && d.metadata.rearm_on_complete
  );
  if (!hasRearm) return "";
  return `<span class="badge badge-neutral" title="Completing re-arms the email blocker instead of marking done">↻ On email</span>`;
}

export function blockerLabelHtml(b: Dependency, stopPropagation = false): string {
  const descHtml = escapeHtml(b.description);
  const stopAttr = stopPropagation ? " data-stop" : "";
  if (b.dep_type === "task" && b.target_task_id && b.target_status !== "missing") {
    return `<span class="blocker-link" role="button" tabindex="0" data-action="open-detail" data-keydown-action="open-detail"${stopAttr} data-kind="task" data-id="${escapeHtml(b.target_task_id)}">${descHtml}</span>`;
  }
  if (b.dep_type === "project" && b.target_project_id && b.target_status !== "missing") {
    return `<span class="blocker-link" role="button" tabindex="0" data-action="open-detail" data-keydown-action="open-detail"${stopAttr} data-kind="project" data-id="${escapeHtml(b.target_project_id)}">${descHtml}</span>`;
  }
  return descHtml;
}

export function blockerDeadEndWaiveBtn(b: Dependency | null | undefined): string {
  if (!b || !b.id || (b.dep_type !== "task" && b.dep_type !== "project")) return "";
  if (
    b.target_status !== "missing" &&
    b.target_status !== "on_hold" &&
    !(b.dep_type === "task" && b.target_project_status === "on_hold")
  )
    return "";
  return `<button type="button" class="mini-btn" style="padding:2px 8px;font-size:11px;flex-shrink:0;" data-action="quick-waive-blocker" data-stop data-id="${escapeHtml(b.id)}">Waive</button>`;
}

export async function quickWaiveBlocker(depId: string): Promise<void> {
  await clearBlocker(depId);
  refresh();
}

export function normalizeTagSlug(raw: unknown): string {
  return String(raw || "")
    .trim()
    .replace(/^#+/, "")
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9_-]/g, "")
    .replace(/^[-_]+|[-_]+$/g, "");
}

export function getTaskTags(t: Task | null | undefined): string[] {
  if (!t) return [];
  const metaTags = t.metadata && Array.isArray(t.metadata.tags) ? (t.metadata.tags as unknown[]) : [];
  const raw = Array.isArray(t.tags) ? t.tags : metaTags;
  return raw.map(normalizeTagSlug).filter(Boolean);
}

export function tagBadgesHtml(t: Task): string {
  const tags = getTaskTags(t);
  if (!tags.length) return "";
  return tags
    .map(
      (slug) =>
        `<button type="button" class="badge badge-tag" data-action="open-tag-view" data-stop data-tag="${escapeHtml(slug)}">#${escapeHtml(slug)}</button>`
    )
    .join("");
}

export interface TagCount {
  tag: string;
  count: number;
}

export function collectTagsFromTasks(tasks: Task[] | null | undefined): TagCount[] {
  const counts = new Map<string, number>();
  for (const t of tasks || []) {
    for (const slug of getTaskTags(t)) {
      counts.set(slug, (counts.get(slug) || 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

export function toggleTagFilter(slug: string): void {
  const clean = normalizeTagSlug(slug);
  if (!clean) return;
  if (app.filterState.tags.includes(clean)) {
    app.filterState.tags = app.filterState.tags.filter((t) => t !== clean);
    syncTabHighlights();
    render();
    pushNavState();
  } else {
    openTagView(clean);
  }
}

export function collectKnownTags(): TagCount[] {
  const me = app.activeUser.toLowerCase();
  const counts = new Map<string, number>();
  for (const t of app.stateCache.allTasks || []) {
    const s = (t.scope || "").toLowerCase();
    if (s !== me && s !== "shared") continue;
    for (const slug of getTaskTags(t)) {
      counts.set(slug, (counts.get(slug) || 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

export function openTagView(slug: string): void {
  const clean = normalizeTagSlug(slug);
  if (!clean) return;
  app.filterState.open = true;
  if (!app.filterState.tags.includes(clean)) {
    app.filterState.tags.push(clean);
  }
  // If user picked a tag after typing "#prefix", strip that "#prefix" token from query
  const cleanedQuery = app.filterState.query
    .split(/\s+/)
    .filter((tok) => tok && !tok.startsWith("#"))
    .join(" ");
  app.filterState.query = cleanedQuery;
  const inp = maybeInputEl("filter-input");
  if (inp) inp.value = cleanedQuery;
  syncTabHighlights();
  render();
  pushNavState();
  const sa = maybeById("scroll-area");
  if (sa) sa.scrollTop = 0;
}

export function checklistBadge(meta: TaskMetadata | null | undefined, extraClass = ""): string {
  const list = meta && Array.isArray(meta.checklist) ? meta.checklist : [];
  if (!list.length) return "";
  const done = list.filter((i) => i && i.done).length;
  const cls = done === list.length ? "badge-check" : "badge-neutral";
  return `<span class="badge ${cls} ${extraClass}">☑ ${done}/${list.length}</span>`;
}

export function unblocksBadge(count: number | null | undefined, taskId = ""): string {
  if (!count) return "";
  if (taskId) {
    return `<button type="button" class="badge badge-neutral title-badge unblocks-btn" title="Needed by ${count} task(s) — tap to view" data-action="open-downstream" data-stop data-id="${escapeHtml(taskId)}">🔓 ${count}</button>`;
  }
  return `<span class="badge badge-neutral title-badge" title="Needed by ${count} task(s)">🔓 ${count}</span>`;
}

export function openDownstreamFromCard(taskId: string): void {
  openDetailModal("task", taskId, { expandDownstream: true });
}

export function isoToLocalInputValue(iso: string | null | undefined): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (isNaN(dt.getTime())) return "";
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

export function localInputValueToIso(val: string | null | undefined): string | null {
  if (!val) return null;
  const dt = new Date(val);
  return isNaN(dt.getTime()) ? null : dt.toISOString();
}

export function toggleRepeatBox(prefix: string): void {
  const freq = selectEl(`${prefix}-repeat-freq`).value;
  const box = byId(`${prefix}-repeat-box`);
  const unitEl = byId(`${prefix}-repeat-unit`);
  const units: Record<string, string> = {
    daily: "day(s)",
    weekly: "week(s)",
    monthly: "month(s)",
    yearly: "year(s)",
  };
  box.style.display = freq === "none" ? "none" : "block";
  if (units[freq]) unitEl.textContent = units[freq];
}

export function readRepeatFromForm(prefix: string): Recurrence | null {
  const freq = selectEl(`${prefix}-repeat-freq`).value;
  if (!freq || freq === "none") return null;
  const rec: Recurrence = {
    frequency: freq,
    interval: Math.max(1, parseInt(inputEl(`${prefix}-repeat-interval`).value || "1", 10)),
    mode: selectEl(`${prefix}-repeat-mode`).value || "schedule",
    lead_days: Math.max(0, parseInt(inputEl(`${prefix}-repeat-lead`).value || "0", 10)),
  };
  const endEl = document.getElementById(`${prefix}-repeat-end`) as HTMLInputElement | null;
  const endVal = (endEl?.value || "").trim();
  if (endVal) rec.ends_on = endVal;
  return rec;
}

export function writeRepeatToForm(prefix: string, rec: Recurrence | null | undefined): void {
  const endEl = document.getElementById(`${prefix}-repeat-end`) as HTMLInputElement | null;
  if (!rec || !rec.frequency) {
    selectEl(`${prefix}-repeat-freq`).value = "none";
    inputEl(`${prefix}-repeat-interval`).value = "1";
    selectEl(`${prefix}-repeat-mode`).value = "schedule";
    inputEl(`${prefix}-repeat-lead`).value = "0";
    if (endEl) endEl.value = "";
  } else {
    selectEl(`${prefix}-repeat-freq`).value = rec.frequency;
    inputEl(`${prefix}-repeat-interval`).value = String(rec.interval || 1);
    selectEl(`${prefix}-repeat-mode`).value = rec.mode || "schedule";
    inputEl(`${prefix}-repeat-lead`).value = String(rec.lead_days || 0);
    if (endEl) endEl.value = (rec.ends_on || "").slice(0, 10);
  }
  toggleRepeatBox(prefix);
}

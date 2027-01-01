/** Detail sheet shared state plus Tags, Checklist, and Blockers tab controllers. */

import { refresh } from "./actions";
import { sendAgentMessage } from "./agent-live";
import { closeDetailModal, isDetailDirty, openClearBlockerConfirm, openDirtyExternalActionConfirm } from "./detail-modal";
import {
  buildDependencyCreatePayload,
  buildDependencyUpdatePayload,
  buildTaskCreatePayload,
} from "./payloads";
import { byId, inputEl, maybeButtonEl, maybeById, maybeInputEl, maybeTextareaEl, selectEl, textareaEl } from "./dom";
import { parseChecklistInput } from "./checklist-parser";
import {
  blockerLabelHtml,
  blockerStateNoteHtml,
  blockerTypeIcon,
  collectKnownTags,
  escapeHtml,
  idTag,
  normalizeTagSlug,
  scopeBadge,
} from "./format";
import { render, scoreItemSearch } from "./render";
import { app, isFeatureEnabled, openChatSheet, saveCache, saveOutbox, toast } from "./state";
import { api, applyOutboxToView, enqueueAction, isConnectivityError, setOffline } from "./sync";
import type {
  ApiError,
  ChecklistItem,
  ChecklistOp,
  Dependency,
  DetailTabName,
  DetailTarget,
  PendingBlockerEntry,
  PendingBlockerPayload,
  PendingConfirmAction,
  Task,
} from "./types";

export const detailState = {
  target: null as DetailTarget | null,
  activeTab: "notes" as DetailTabName,
  checklist: [] as ChecklistItem[],
  editingChecklistIdx: null as number | null,
  checklistOrdered: false,
  tags: [] as string[],
  blockersCount: 0,
  selectedBlockerTaskId: null as string | null,
  selectedBlockerTaskTitle: "",
  blockers: [] as Dependency[],
  pendingBlockers: [] as PendingBlockerEntry[],
  pendingConfirmAction: null as PendingConfirmAction | null,
};

export function renderDetailTags(): void {
  const box = maybeById("d-tag-chips");
  if (!box) return;
  box.innerHTML = detailState.tags
    .map(
      (slug) => `
    <span class="tag-chip">#${escapeHtml(slug)}<button type="button" data-action="remove-detail-tag" data-stop data-tag="${escapeHtml(slug)}" aria-label="Remove tag ${escapeHtml(slug)}">×</button></span>
  `
    )
    .join("");
}

export function addDetailTag(raw: string): void {
  const parts = String(raw || "")
    .split(/[,\s]+/)
    .map(normalizeTagSlug)
    .filter(Boolean);
  let changed = false;
  for (const slug of parts) {
    if (!detailState.tags.includes(slug)) {
      detailState.tags.push(slug);
      changed = true;
    }
  }
  if (changed) renderDetailTags();
  renderTagSuggestions(true);
}

export function removeDetailTag(slug: string): void {
  detailState.tags = detailState.tags.filter((t) => t !== slug);
  renderDetailTags();
  renderTagSuggestions(false);
}

export function commitPendingTagInput(): void {
  const inp = maybeInputEl("d-tag-input");
  if (!inp) return;
  const raw = inp.value.trim();
  if (raw) {
    addDetailTag(raw);
    inp.value = "";
  }
}

export function handleTagInputKeydown(e: KeyboardEvent): void {
  const inp = e.target as HTMLInputElement | null;
  if (!inp) return;
  if (e.key === "Enter" || e.key === "," || e.key === " ") {
    if (inp.value.trim()) {
      e.preventDefault();
      commitPendingTagInput();
    } else if (e.key === "Enter") {
      e.preventDefault();
    }
  } else if (e.key === "Backspace" && !inp.value && detailState.tags.length) {
    detailState.tags.pop();
    renderDetailTags();
    renderTagSuggestions(true);
  }
}

export function renderTagSuggestions(show = false): void {
  const box = maybeById("d-tag-suggestions");
  const inp = maybeInputEl("d-tag-input");
  if (!box || !inp) return;
  const q = normalizeTagSlug(inp.value);
  const candidates = collectKnownTags()
    .filter((x) => !detailState.tags.includes(x.tag) && (!q || x.tag.includes(q)))
    .slice(0, 8);
  if (!candidates.length || (!show && !box.classList.contains("open"))) {
    box.classList.remove("open");
    box.innerHTML = "";
    return;
  }
  box.innerHTML = candidates
    .map(
      (x) => `
    <button type="button" class="tag-sug-btn" data-mousedown-action="add-detail-tag" data-tag="${escapeHtml(x.tag)}">#${escapeHtml(x.tag)}</button>
  `
    )
    .join("");
  box.classList.add("open");
}

export function hideTagSuggestions(): void {
  const box = maybeById("d-tag-suggestions");
  if (box) box.classList.remove("open");
}

export function setDetailTab(tabName: DetailTabName): void {
  detailState.activeTab = tabName;
  document.querySelectorAll<HTMLButtonElement>("#d-tabs .detail-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.dtab === tabName);
  });
  (["notes", "checklist", "blockers", "schedule"] as const).forEach((name) => {
    const pane = maybeById(`d-pane-${name}`);
    if (pane) pane.classList.toggle("active", name === tabName);
  });
  const body = maybeById("detail-body");
  if (body) body.scrollTop = 0;
}

export function updateDetailTabBadges(): void {
  const notesBtn = document.querySelector<HTMLElement>('#d-tabs .detail-tab[data-dtab="notes"]');
  const checkBtn = document.querySelector<HTMLElement>('#d-tabs .detail-tab[data-dtab="checklist"]');
  const blockBtn = document.querySelector<HTMLElement>('#d-tabs .detail-tab[data-dtab="blockers"]');
  const schedBtn = document.querySelector<HTMLElement>('#d-tabs .detail-tab[data-dtab="schedule"]');

  if (notesBtn) {
    const hasNotes = Boolean((textareaEl("d-notes").value || "").trim());
    notesBtn.innerHTML = hasNotes ? `Notes<span class="tab-dot"></span>` : "Notes";
  }
  if (checkBtn) {
    if (detailState.checklist.length) {
      const doneCount = detailState.checklist.filter((i) => i.done).length;
      checkBtn.textContent = `List ${doneCount}/${detailState.checklist.length}`;
    } else {
      checkBtn.textContent = "Checklist";
    }
  }
  if (blockBtn) {
    blockBtn.textContent = detailState.blockersCount > 0 ? `Blockers (${detailState.blockersCount})` : "Blockers";
  }
  if (schedBtn) {
    const freqVal = (maybeById<HTMLSelectElement>("d-repeat-freq")?.value || "");
    const hasSched = Boolean(
      maybeInputEl("d-due")?.value ||
        maybeInputEl("d-remind")?.value ||
        (freqVal && freqVal !== "none")
    );
    schedBtn.innerHTML = hasSched ? `Schedule<span class="tab-dot"></span>` : "Schedule";
  }
}

export function makeChecklistId(): string {
  return `${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 6)}`;
}

const checklistPendingByTask = new Map<string, number>();
let checklistChain: Promise<void> = Promise.resolve();

export function hasPendingChecklistOps(taskId: string): boolean {
  if ((checklistPendingByTask.get(taskId) || 0) > 0) return true;
  return app.outbox.some((o) => o.kind === "checklist_ops" && o.taskId === taskId);
}

function advanceUpdatedAt(
  current: string | null | undefined,
  next: string | null | undefined
): string | null {
  if (!next) return current || null;
  if (!current) return next;
  return next > current ? next : current;
}

export function syncLocalTaskUpdatedAt(taskId: string, updatedAt: string | null | undefined): void {
  if (!updatedAt) return;
  let changed = false;
  for (const arr of [
    app.stateCache.allTasks,
    app.stateCache.nextActions,
    app.stateCache.blockedTasks,
    app.stateCache.completedTasks,
  ]) {
    if (!Array.isArray(arr)) continue;
    const found = arr.find((t) => t.id === taskId);
    if (found) {
      const next = advanceUpdatedAt(found.updated_at, updatedAt);
      if (next && next !== found.updated_at) {
        found.updated_at = next;
        changed = true;
      }
    }
  }
  if (changed) saveCache();
}

export async function flushPendingChecklistOps(): Promise<void> {
  try {
    await checklistChain;
  } catch {
    // Individual checklist errors are already handled inside persistChecklistOps
  }
}

function syncLocalChecklistCache(
  taskId: string,
  list: ChecklistItem[],
  ordered = detailState.checklistOrdered,
  updatedAt?: string | null
): void {
  for (const arr of [
    app.stateCache.allTasks,
    app.stateCache.nextActions,
    app.stateCache.blockedTasks,
    app.stateCache.completedTasks,
  ]) {
    if (!Array.isArray(arr)) continue;
    const found = arr.find((t) => t.id === taskId);
    if (found) {
      found.metadata = { ...(found.metadata || {}), checklist: list, checklist_ordered: Boolean(ordered) };
      if (updatedAt) {
        const next = advanceUpdatedAt(found.updated_at, updatedAt);
        if (next) found.updated_at = next;
      }
    }
  }
  saveCache();
  render();
}

export async function persistChecklistOps(ops: ChecklistOp[]): Promise<void> {
  if (!ops || !ops.length) return;
  const target = detailState.target;
  if (!target || target.mode !== "edit" || target.kind !== "task" || !target.id) {
    return;
  }
  const taskId = target.id;
  const cleanList: ChecklistItem[] = detailState.checklist.map((i) => ({
    id: i.id || "",
    text: i.text,
    done: i.done,
  }));
  if (target.isQueuedCreate) {
    const entry = app.outbox.find((o) => o.id === taskId && o.kind === "create_task");
    if (entry && entry.payload) {
      entry.payload.metadata = {
        ...((entry.payload.metadata as Record<string, unknown>) || {}),
        checklist: cleanList,
        checklist_ordered: detailState.checklistOrdered,
      };
      saveOutbox();
      render();
    }
    return;
  }
  const payload = {
    ops,
    actor: app.activeUser,
  };
  // Optimistically update local cache so badges stay in sync immediately
  syncLocalChecklistCache(taskId, cleanList, detailState.checklistOrdered);
  if (app.isOffline) {
    enqueueAction({ kind: "checklist_ops", taskId, payload });
    return;
  }
  checklistPendingByTask.set(taskId, (checklistPendingByTask.get(taskId) || 0) + 1);
  const run = async (): Promise<void> => {
    try {
      if (app.isOffline) {
        enqueueAction({ kind: "checklist_ops", taskId, payload });
        return;
      }
      const updated = await api<Task>(
        `/api/tasks/${encodeURIComponent(taskId)}/checklist`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
        8000
      );
      if (updated && updated.metadata) {
        const isLastForTask = (checklistPendingByTask.get(taskId) || 1) <= 1;
        const serverList: ChecklistItem[] = Array.isArray(updated.metadata.checklist)
          ? updated.metadata.checklist
              .map((i) => ({ id: String(i.id || ""), text: String(i.text || ""), done: Boolean(i.done) }))
              .filter((i) => i.text)
          : cleanList;
        const serverOrdered = Boolean(updated.metadata.checklist_ordered);
        if (detailState.target && detailState.target.id === taskId) {
          if (updated.updated_at) {
            detailState.target.loadedUpdatedAt = advanceUpdatedAt(
              detailState.target.loadedUpdatedAt,
              updated.updated_at
            );
          }
          if (isLastForTask) {
            detailState.checklist = serverList;
            detailState.checklistOrdered = serverOrdered;
            renderDetailChecklist();
          }
        }
        if (isLastForTask) {
          syncLocalChecklistCache(taskId, serverList, serverOrdered, updated.updated_at);
        } else {
          syncLocalTaskUpdatedAt(taskId, updated.updated_at);
        }
      }
    } catch (rawErr) {
      const err = rawErr as ApiError;
      if (isConnectivityError(err)) {
        setOffline(true);
        enqueueAction({ kind: "checklist_ops", taskId, payload });
      } else {
        toast(`Error saving checklist: ${err.message}`);
      }
    } finally {
      const left = (checklistPendingByTask.get(taskId) || 1) - 1;
      if (left <= 0) {
        checklistPendingByTask.delete(taskId);
      } else {
        checklistPendingByTask.set(taskId, left);
      }
    }
  };
  const next = checklistChain.then(run, run);
  checklistChain = next;
  await next;
}

export function renderDetailChecklist(): void {
  const box = byId("d-checklist-items");
  const footer = maybeById("d-checklist-footer");
  const clearBtn = maybeById("d-clear-checked-btn");
  document.querySelectorAll<HTMLButtonElement>("#d-checklist-mode-seg .detail-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.cmode === (detailState.checklistOrdered ? "ordered" : "unordered"));
  });
  const newInp = maybeTextareaEl("d-checklist-new");
  if (newInp) {
    newInp.placeholder = detailState.checklistOrdered
      ? "Add step(s) or paste a list..."
      : "Add item(s) or paste a list...";
  }
  const doneCount = detailState.checklist.filter((i) => i.done).length;
  const uncheckedCount = detailState.checklist.filter((i) => !i.done && i.text.trim()).length;
  const isSavedTask = Boolean(
    detailState.target &&
      detailState.target.mode === "edit" &&
      detailState.target.kind === "task" &&
      !detailState.target.isQueuedCreate &&
      detailState.target.id
  );
  const showExplode = Boolean(detailState.target && detailState.target.kind === "task") && uncheckedCount > 0;
  const showClear = !detailState.checklistOrdered && doneCount > 0;
  const explodeBtn = maybeButtonEl("d-explode-checklist-btn");
  const checklistHint = maybeById("d-checklist-autosave-hint");
  if (checklistHint) checklistHint.style.display = isSavedTask ? "block" : "none";
  updateDetailTabBadges();
  if (footer) {
    footer.style.display = showClear || showExplode ? "flex" : "none";
  }
  if (clearBtn) {
    clearBtn.style.display = showClear ? "" : "none";
    clearBtn.textContent = `Clear checked (${doneCount})`;
  }
  if (explodeBtn) {
    explodeBtn.style.display = showExplode ? "" : "none";
    explodeBtn.disabled = !isSavedTask || app.isOffline;
    explodeBtn.style.opacity = !isSavedTask || app.isOffline ? "0.55" : "";
    if (!isSavedTask) {
      explodeBtn.textContent = "Turn into Project (save first)";
    } else {
      explodeBtn.textContent =
        (detailState.checklistOrdered
          ? `Turn into Project (${uncheckedCount} steps)…`
          : `Turn into Project (${uncheckedCount})…`) + (app.isOffline ? " (Offline)" : "");
    }
  }
  if (!detailState.checklist.length) {
    box.innerHTML = `<div style="font-size:13px;color:var(--muted);padding:6px 0;">No checklist items yet. Type above, comma-separate, or paste a list.</div>`;
    return;
  }
  const indexed = detailState.checklist.map((item, idx) => ({ item, idx }));
  const renderRowText = (item: ChecklistItem, idx: number): string => {
    if (detailState.editingChecklistIdx === idx) {
      return `<input id="checklist-edit-input" class="checklist-edit-input" type="text" value="${escapeHtml(item.text)}" data-keydown-action="checklist-edit-key" data-blur-action="commit-checklist-edit" data-idx="${idx}" />`;
    }
    return `<span data-action="toggle-checklist-item" data-idx="${idx}" style="cursor:pointer;">${escapeHtml(item.text)}</span>`;
  };
  const renderEditBtn = (idx: number): string =>
    detailState.editingChecklistIdx === idx
      ? ""
      : `<button type="button" class="mini-btn" style="padding:2px 6px;" data-action="start-edit-checklist-item" data-idx="${idx}" aria-label="Edit item" title="Edit">✎</button>`;
  if (detailState.checklistOrdered) {
    // Ordered steps: preserve exact 1, 2, 3 order even when checked, with compact reorder controls
    const lastIdx = detailState.checklist.length - 1;
    box.innerHTML = indexed
      .map(
        ({ item, idx }) => `
      <div class="checklist-row ${item.done ? "done" : ""}">
        <div class="checklist-step-num">${idx + 1}.</div>
        <input type="checkbox" ${item.done ? "checked" : ""} data-change-action="toggle-checklist-item" data-idx="${idx}" />
        ${renderRowText(item, idx)}
        ${renderEditBtn(idx)}
        <button type="button" class="mini-btn checklist-move-btn" ${idx === 0 ? "disabled" : ""} data-action="move-checklist-item" data-idx="${idx}" data-delta="-1" aria-label="Move up" title="Move up">↑</button>
        <button type="button" class="mini-btn checklist-move-btn" ${idx === lastIdx ? "disabled" : ""} data-action="move-checklist-item" data-idx="${idx}" data-delta="1" aria-label="Move down" title="Move down">↓</button>
        <button type="button" class="mini-btn" style="padding:2px 7px;" data-action="remove-checklist-item" data-idx="${idx}" aria-label="Remove">×</button>
      </div>
    `
      )
      .join("");
    return;
  }
  // Unordered: unchecked items first, checked items sink cleanly to the bottom
  const ordered = [...indexed.filter((x) => !x.item.done), ...indexed.filter((x) => x.item.done)];
  box.innerHTML = ordered
    .map(
      ({ item, idx }) => `
    <div class="checklist-row ${item.done ? "done" : ""}">
      <input type="checkbox" ${item.done ? "checked" : ""} data-change-action="toggle-checklist-item" data-idx="${idx}" />
      ${renderRowText(item, idx)}
      ${renderEditBtn(idx)}
      <button type="button" class="mini-btn" style="padding:2px 7px;" data-action="remove-checklist-item" data-idx="${idx}" aria-label="Remove">×</button>
    </div>
  `
    )
    .join("");
}

export function startEditChecklistItem(idx: number): void {
  if (!detailState.checklist[idx]) return;
  detailState.editingChecklistIdx = idx;
  renderDetailChecklist();
  const inp = maybeInputEl("checklist-edit-input");
  if (inp) {
    inp.focus();
    inp.setSelectionRange(inp.value.length, inp.value.length);
  }
}

export function handleChecklistEditKey(event: KeyboardEvent, idx: number): void {
  if (event.key === "Enter") {
    event.preventDefault();
    commitChecklistEdit(idx);
  } else if (event.key === "Escape") {
    event.preventDefault();
    cancelChecklistEdit();
  }
}

export function cancelChecklistEdit(): void {
  if (detailState.editingChecklistIdx === null) return;
  detailState.editingChecklistIdx = null;
  renderDetailChecklist();
}

export function commitChecklistEdit(idx: number): void {
  if (detailState.editingChecklistIdx !== idx) return;
  const item = detailState.checklist[idx];
  const inp = maybeInputEl("checklist-edit-input");
  const nextText = inp ? inp.value.trim() : "";
  detailState.editingChecklistIdx = null;
  if (item && nextText && nextText !== item.text) {
    const oldText = item.text;
    item.text = nextText;
    renderDetailChecklist();
    persistChecklistOps([{ op: "rename", id: item.id || undefined, text: oldText, new_text: nextText }]);
  } else {
    renderDetailChecklist();
  }
}

export function toggleChecklistOrdered(ordered: boolean): void {
  const next = Boolean(ordered);
  if (next === detailState.checklistOrdered) return;
  detailState.checklistOrdered = next;
  renderDetailChecklist();
  persistChecklistOps([{ op: "set_ordered", ordered: detailState.checklistOrdered }]);
}

export function moveChecklistItem(idx: number, delta: number): void {
  const newIdx = idx + delta;
  if (newIdx < 0 || newIdx >= detailState.checklist.length) return;
  detailState.editingChecklistIdx = null;
  const item = detailState.checklist[idx];
  detailState.checklist.splice(idx, 1);
  detailState.checklist.splice(newIdx, 0, item);
  renderDetailChecklist();
  persistChecklistOps([{ op: "move", id: item.id || undefined, text: item.text, delta }]);
}

export function addChecklistItem(): void {
  const inp = textareaEl("d-checklist-new");
  const raw = inp.value;
  const { items: parts, looksNumbered } = parseChecklistInput(raw);
  if (!parts.length) return;
  const ops: ChecklistOp[] = [];
  if (looksNumbered && detailState.checklist.length === 0 && !detailState.checklistOrdered) {
    detailState.checklistOrdered = true;
    ops.push({ op: "set_ordered", ordered: true });
  }
  for (const text of parts) {
    const existing = detailState.checklist.find((i) => i.text.toLowerCase() === text.toLowerCase());
    if (existing) {
      if (existing.done) {
        existing.done = false; // re-add checked item back to top!
        ops.push({ op: "add", id: existing.id || undefined, text });
      }
    } else {
      const cid = makeChecklistId();
      detailState.checklist.push({ id: cid, text, done: false });
      ops.push({ op: "add", id: cid, text });
    }
  }
  inp.value = "";
  inp.style.height = "";
  if (ops.length) {
    renderDetailChecklist();
    persistChecklistOps(ops);
  }
  inp.focus();
}

export function toggleChecklistItem(idx: number): void {
  const item = detailState.checklist[idx];
  if (!item) return;
  detailState.editingChecklistIdx = null;
  item.done = !item.done;
  renderDetailChecklist();
  persistChecklistOps([{ op: "set_done", id: item.id || undefined, text: item.text, done: item.done }]);
}

export function removeChecklistItem(idx: number): void {
  const item = detailState.checklist[idx];
  if (!item) return;
  detailState.editingChecklistIdx = null;
  detailState.checklist.splice(idx, 1);
  renderDetailChecklist();
  persistChecklistOps([{ op: "remove", id: item.id || undefined, text: item.text }]);
}

export function clearCheckedItems(): void {
  const checkedIds = detailState.checklist.filter((i) => i.done && i.id).map((i) => i.id);
  const before = detailState.checklist.length;
  detailState.checklist = detailState.checklist.filter((i) => !i.done);
  if (detailState.checklist.length !== before) {
    renderDetailChecklist();
    persistChecklistOps([{ op: "clear_checked", ids: checkedIds.length ? checkedIds : undefined }]);
    toast("Cleared checked items");
  }
}

export function syncBlockerContextControls(): void {
  const isSavedTask = Boolean(
    detailState.target &&
      detailState.target.mode === "edit" &&
      detailState.target.kind === "task" &&
      !detailState.target.isQueuedCreate &&
      detailState.target.id
  );
  const askBtn = maybeButtonEl("b-email-ask-agent-btn");
  if (askBtn) {
    const showAskBtn = isFeatureEnabled("agent") && isFeatureEnabled("gmail");
    askBtn.style.display = showAskBtn ? "" : "none";
    askBtn.disabled = !isSavedTask || app.isOffline;
    askBtn.style.opacity = !isSavedTask || app.isOffline ? "0.55" : "";
    if (!isSavedTask) {
      askBtn.textContent = "Ask Agent to set up email blocker (save first)";
    } else if (app.isOffline) {
      askBtn.textContent = "Ask Agent to set up email blocker… (Offline)";
    } else {
      askBtn.textContent = "Ask Agent to set up email blocker…";
    }
  }
  const testBtn = maybeButtonEl("b-email-test-btn");
  if (testBtn) {
    testBtn.style.display = isFeatureEnabled("gmail") ? "" : "none";
    testBtn.disabled = app.isOffline;
    testBtn.textContent = app.isOffline ? "Offline" : "Test";
  }
  const blockerHint = maybeById("d-blockers-autosave-hint");
  if (blockerHint) blockerHint.style.display = isSavedTask ? "block" : "none";
}

export function setBlockerType(type: string): void {
  const req = type || "task";
  const t = req === "email" && !isFeatureEnabled("gmail") ? "task" : req;
  inputEl("b-type").value = t;
  document.querySelectorAll<HTMLButtonElement>("#b-type-seg .detail-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.btype === t);
  });
  byId("b-task-wrap").style.display = t === "task" ? "block" : "none";
  const bProjWrap = maybeById("b-project-wrap");
  if (bProjWrap) bProjWrap.style.display = t === "project" ? "block" : "none";
  byId("b-date-wrap").style.display = t === "date" ? "block" : "none";
  byId("b-email-wrap").style.display = t === "email" ? "block" : "none";
  if (t === "project") {
    const pSel = document.getElementById("b-project") as HTMLSelectElement | null;
    if (pSel) {
      const ownProjId = (document.getElementById("d-project") as HTMLSelectElement | null)?.value || "";
      const projs = (app.stateCache.projects || []).filter(
        (p) => p.status !== "list" && p.status !== "completed" && p.id !== ownProjId
      );
      const curVal = pSel.value;
      pSel.innerHTML =
        `<option value="">Select prerequisite project…</option>` +
        projs
          .map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.title)}</option>`)
          .join("");
      if (curVal && projs.some((p) => p.id === curVal)) pSel.value = curVal;
    }
  }
  syncBlockerContextControls();
}

export function resetBlockerInputs(): void {
  detailState.selectedBlockerTaskId = null;
  detailState.selectedBlockerTaskTitle = "";
  inputEl("b-task-search").value = "";
  byId("b-task-selected").style.display = "none";
  byId("b-task-picker").style.display = "none";
  inputEl("b-date").value = "";
  const bProjSel = document.getElementById("b-project") as HTMLSelectElement | null;
  if (bProjSel) bProjSel.value = "";
  inputEl("b-email-desc").value = "";
  inputEl("b-email-query").value = "";
  const rearmCb = maybeInputEl("b-email-rearm");
  if (rearmCb) rearmCb.checked = false;
  const testBox = maybeById("b-email-test-result");
  if (testBox) {
    testBox.style.display = "none";
    testBox.innerHTML = "";
  }
  const errBox = maybeById("b-email-auth-warn");
  if (errBox) {
    const errors = app.stateCache.gmailAuthErrors || [];
    const activeErr =
      errors.find((e) => e.member.toLowerCase() === app.activeUser.toLowerCase()) || errors[0] || null;
    if (!activeErr) {
      errBox.style.display = "none";
      errBox.textContent = "";
    } else {
      const cmd =
        activeErr.member && activeErr.member !== "Household"
          ? `hh gmail auth --member ${activeErr.member}`
          : "hh gmail auth";
      errBox.innerHTML = `<strong>Gmail disconnected for ${escapeHtml(activeErr.member)}.</strong> Testing and auto-unblocking won't work until re-authorized with <code>${escapeHtml(cmd)}</code>.`;
      errBox.style.display = "block";
    }
  }
}

export function insertEmailQueryOperator(op: string): void {
  const inp = maybeInputEl("b-email-query");
  if (!inp) return;
  const cur = inp.value;
  const needsSpace = cur.length > 0 && !/\s$/.test(cur);
  const insert = (needsSpace ? " " : "") + op;
  const pos = cur.length + insert.length;
  inp.value = cur + insert;
  inp.focus();
  if (op === '""') {
    inp.setSelectionRange(pos - 1, pos - 1);
  } else {
    inp.setSelectionRange(pos, pos);
  }
}

export async function testEmailBlockerQuery(explicitQuery: string | null = null): Promise<void> {
  const q = (explicitQuery !== null ? explicitQuery : inputEl("b-email-query").value).trim();
  const box = maybeById("b-email-test-result");
  if (!q) {
    toast("Enter a Gmail query to test");
    return;
  }
  if (box) {
    box.style.display = "block";
    box.textContent = `Testing Gmail query: ${q} …`;
  }
  try {
    const memberParam = app.activeUser ? `&member=${encodeURIComponent(app.activeUser)}` : "";
    const res = await api<{ effective_query?: string; matches?: Array<{ subject: string; from: string }> }>(
      `/api/gmail/test-query?q=${encodeURIComponent(q)}&max_results=3${memberParam}`,
      {},
      15000
    );
    const matches = res.matches || [];
    if (box) {
      if (!matches.length) {
        box.innerHTML = `<strong>0 recent matches</strong> for <code>${escapeHtml(res.effective_query || q)}</code>`;
      } else {
        const lines = matches
          .map(
            (m) =>
              `<div style="margin-top:3px;">• <strong>${escapeHtml(m.subject)}</strong> <span style="opacity:0.8;">(${escapeHtml(m.from)})</span></div>`
          )
          .join("");
        box.innerHTML = `<strong>${matches.length} recent match${matches.length === 1 ? "" : "es"}</strong> for <code>${escapeHtml(res.effective_query || q)}</code>${lines}`;
      }
    }
  } catch (rawErr) {
    const err = rawErr as Error;
    if (box) {
      box.innerHTML = `<span style="color:var(--danger);">Test failed: ${escapeHtml(err.message)}</span>`;
    } else {
      toast(`Test failed: ${err.message}`);
    }
  } finally {
    if (isFeatureEnabled("gmail")) {
      api<{ errors?: import("./types").GmailAuthErrorInfo[] }>("/api/gmail/health")
        .then((health) => {
          if (health && Array.isArray(health.errors)) {
            app.stateCache.gmailAuthErrors = health.errors;
            saveCache();
            render();
          }
        })
        .catch(() => {});
    }
  }
}

export async function editEmailBlockerQuery(depId: string): Promise<void> {
  const b = detailState.blockers.find((x) => x.id === depId);
  if (!b) return;
  const next = prompt("Edit Gmail query for this email blocker:", b.source_query || "");
  if (next === null) return;
  try {
    const updated = await api<{ source_query?: string }>(`/api/dependencies/${encodeURIComponent(depId)}`, {
      method: "PATCH",
      body: JSON.stringify(buildDependencyUpdatePayload({ sourceQuery: next.trim(), actor: app.activeUser })),
    });
    b.source_query = updated.source_query || "";
    renderDetailBlockersRows();
    refresh();
    toast("Updated Gmail query");
  } catch (rawErr) {
    const err = rawErr as Error;
    toast(`Error updating query: ${err.message}`);
  }
}

export async function toggleEmailBlockerRearm(depId: string): Promise<void> {
  const b = detailState.blockers.find((x) => x.id === depId);
  if (!b) return;
  const current = !!(b.metadata && b.metadata.rearm_on_complete);
  const next = !current;
  try {
    const updated = await api<{ metadata?: Record<string, unknown> }>(
      `/api/dependencies/${encodeURIComponent(depId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(
          buildDependencyUpdatePayload({
            metadata: { rearm_on_complete: next },
            actor: app.activeUser,
          })
        ),
      }
    );
    b.metadata = updated.metadata || { ...(b.metadata || {}), rearm_on_complete: next };
    renderDetailBlockersRows();
    refresh();
    toast(next ? "Blocker will re-arm on complete" : "Blocker re-arm turned off");
  } catch (rawErr) {
    const err = rawErr as Error;
    toast(`Error updating blocker: ${err.message}`);
  }
}

export function toggleDownstreamPanel(forceOpen: boolean | null = null): void {
  const panel = maybeById("d-downstream-panel");
  if (!panel) return;
  const open = forceOpen !== null ? forceOpen : !panel.classList.contains("open");
  panel.classList.toggle("open", open);
}

export function renderDetailBlockersRows(): void {
  const listEl = byId("d-blockers-list");
  const total = detailState.blockers.length + detailState.pendingBlockers.length;
  detailState.blockersCount = total;
  updateDetailTabBadges();

  if (!total) {
    listEl.innerHTML = `<div style="font-size:13px;color:var(--muted);padding:6px 0;">No active blockers.</div>`;
    return;
  }
  const savedHtml = detailState.blockers
    .map((b) => {
      const isEmail = b.dep_type === "email";
      const queryLine = isEmail
        ? `<div style="margin-top:3px;font-size:12px;color:var(--muted);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all;">Query: ${b.source_query ? escapeHtml(b.source_query) : "(none)"}</div>`
        : "";
      const isRearm = !!(isEmail && b.metadata && b.metadata.rearm_on_complete);
      const emailBtns =
        isEmail && b.id
          ? `<button type="button" class="mini-btn" style="padding:2px 7px;font-size:11px;${isRearm ? "border-color:var(--accent-border);color:var(--accent-text);" : ""}" data-action="toggle-email-blocker-rearm" data-id="${escapeHtml(b.id)}" title="${isRearm ? "Disable re-arm on complete" : "Enable re-arm on complete"}">↻</button>` +
            `<button type="button" class="mini-btn" style="padding:2px 7px;font-size:11px;" data-action="edit-email-blocker-query" data-id="${escapeHtml(b.id)}">Edit</button>` +
            (b.source_query
              ? `<button type="button" class="mini-btn" style="padding:2px 7px;font-size:11px;" data-action="test-email-blocker-query" data-query="${escapeHtml(b.source_query)}">Test</button>`
              : "")
          : "";
      return `
      <div class="checklist-row" style="align-items:flex-start;">
        <span style="flex:1;min-width:0;">${blockerTypeIcon(b.dep_type)}${idTag(b.id)} ${blockerLabelHtml(b, false)}${blockerStateNoteHtml(b)}${queryLine}</span>
        <div style="display:flex;gap:4px;flex-shrink:0;">
          ${emailBtns}
          ${b.id ? `<button type="button" class="mini-btn" style="padding:2px 7px;" data-action="open-clear-blocker-confirm" data-id="${escapeHtml(b.id)}" data-dep-type="${escapeHtml(b.dep_type)}" data-desc="${escapeHtml(b.description)}" aria-label="Clear blocker">×</button>` : ""}
        </div>
      </div>`;
    })
    .join("");
  const pendingHtml = detailState.pendingBlockers
    .map((p, idx) => {
      const icon = p.payload.dep_type === "task_new" ? "🆕" : blockerTypeIcon(p.payload.dep_type);
      return `
    <div class="checklist-row">
      <span>${icon} ${escapeHtml(p.label)}</span>
      <button type="button" class="mini-btn" style="padding:2px 7px;" data-action="remove-pending-blocker" data-idx="${idx}" aria-label="Remove blocker">×</button>
    </div>
  `;
    })
    .join("");
  listEl.innerHTML = savedHtml + pendingHtml;
  syncBlockerContextControls();
}

export function removePendingBlocker(idx: number): void {
  detailState.pendingBlockers.splice(idx, 1);
  if (detailState.target && detailState.target.isQueuedCreate) {
    const entry = app.outbox.find((o) => o.id === detailState.target?.id && o.kind === "create_task");
    if (entry) {
      entry.pendingBlockers = detailState.pendingBlockers.slice();
      saveOutbox();
    }
  }
  renderDetailBlockersRows();
}

export function renderDetailBlockersList(item: Task | null): void {
  const downstreamBtn = maybeById("d-downstream-btn");
  const downstreamPanel = maybeById("d-downstream-panel");
  const unblocksListEl = byId("d-unblocks-list");
  detailState.blockers = ((item && item.blockers) || []).slice();
  const downstream =
    item && item.id
      ? (app.stateCache.allTasks || []).filter(
          (t) =>
            (t.status === "todo" || t.status === "in_progress") &&
            (t.blockers || []).some((b) => b.dep_type === "task" && b.target_task_id === item.id)
        )
      : [];

  renderDetailBlockersRows();

  if (downstreamPanel) downstreamPanel.classList.remove("open");
  if (downstream.length) {
    if (downstreamBtn) {
      downstreamBtn.textContent = `🔓 ${downstream.length}`;
      downstreamBtn.title = `Needed by ${downstream.length} task(s) — tap to view`;
      downstreamBtn.style.display = "inline-block";
    }
    unblocksListEl.innerHTML = downstream
      .map(
        (t) => `
      <div class="blocker-item" style="margin-bottom:6px;">
        <span data-action="open-detail" data-kind="task" data-id="${escapeHtml(t.id)}" style="cursor:pointer;color:var(--accent-text);font-weight:600;">→ ${escapeHtml(t.title)}${idTag(t.id)}</span>
        ${scopeBadge(t.scope)}
      </div>
    `
      )
      .join("");
  } else {
    if (downstreamBtn) downstreamBtn.style.display = "none";
    unblocksListEl.innerHTML = "";
  }
}

export function onBlockerTaskSearchInput(): void {
  if (detailState.selectedBlockerTaskId) {
    detailState.selectedBlockerTaskId = null;
    detailState.selectedBlockerTaskTitle = "";
    const sel = maybeById("b-task-selected");
    if (sel) {
      sel.style.display = "none";
      sel.textContent = "";
    }
  }
  renderBlockerTaskPicker();
}

function quickBlockerContextHint(): string {
  const parts: string[] = [];
  const projId = maybeInputEl("d-project")?.value || (document.getElementById("d-project") as HTMLSelectElement | null)?.value || "";
  if (projId) {
    const proj = (app.stateCache.projects || []).find((p) => p.id === projId);
    if (proj) parts.push(proj.title);
  }
  const scopeVal = (document.getElementById("d-scope") as HTMLSelectElement | null)?.value || app.activeUser;
  if (scopeVal) parts.push(scopeVal);
  return parts.length ? parts.join(" · ") : "";
}

export function renderBlockerTaskPicker(): void {
  const picker = byId("b-task-picker");
  const raw = (inputEl("b-task-search").value || "").trim();
  const tokens = raw.toLowerCase().split(/\s+/).filter(Boolean);
  const { nextList, blockedList } = applyOutboxToView(
    app.stateCache.projects || [],
    app.stateCache.nextActions || [],
    app.stateCache.blockedTasks || [],
    app.stateCache.completedTasks || []
  );
  const me = app.activeUser.toLowerCase();
  const seen = new Set<string>();
  const candidates: Array<{ t: Task; score: number }> = [];
  for (const t of [...nextList, ...blockedList]) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    if (detailState.target && t.id === detailState.target.id) continue;
    if (t._queued) continue;
    const s = (t.scope || "").toLowerCase();
    if (s !== me && s !== "shared") continue;
    if (!tokens.length) {
      candidates.push({ t, score: 1 });
    } else {
      const res = scoreItemSearch(tokens, [
        { text: t.title, weight: 100, isTitle: true },
        { text: t.project_title || "", weight: 40, isTitle: false },
      ]);
      if (res) candidates.push({ t, score: res.score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const hasExactMatch =
    Boolean(raw) && candidates.some(({ t }) => t.title.trim().toLowerCase() === raw.toLowerCase());
  const hint = quickBlockerContextHint();
  const createRowHtml =
    raw && !hasExactMatch
      ? `<div class="picker-item" style="font-weight:600;color:var(--accent-text);border-bottom:${candidates.length ? "1px solid var(--border)" : "none"};" data-action="quick-create-blocker-task">+ Create "${escapeHtml(raw)}" as blocker${hint ? ` <span style="font-weight:400;color:var(--muted);">(${escapeHtml(hint)})</span>` : ""}</div>`
      : "";
  if (!raw && !candidates.length) {
    picker.style.display = "none";
    return;
  }
  if (!candidates.length && !createRowHtml) {
    picker.style.display = "block";
    picker.innerHTML = `<div class="picker-item" style="color:var(--muted);">No matching open tasks</div>`;
    return;
  }
  picker.style.display = "block";
  picker.innerHTML =
    createRowHtml +
    candidates
      .slice(0, 12)
      .map(
        ({ t }) => `
    <div class="picker-item ${detailState.selectedBlockerTaskId === t.id ? "selected" : ""}" data-action="select-blocker-task" data-id="${escapeHtml(t.id)}" data-title="${escapeHtml(t.title)}">
      ${escapeHtml(t.title)}${idTag(t.id)}${t.project_title ? ` <span style="color:var(--muted);">(${escapeHtml(t.project_title)})</span>` : ""}
    </div>
  `
      )
      .join("");
}

export function selectBlockerTask(taskId: string, title: string): void {
  detailState.selectedBlockerTaskId = taskId;
  detailState.selectedBlockerTaskTitle = title;
  const sel = byId("b-task-selected");
  sel.textContent = `Selected: ${title}`;
  sel.style.display = "block";
  byId("b-task-picker").style.display = "none";
}

export function autoGrow(el: HTMLElement | null, maxPx = 140): void {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, maxPx)}px`;
}

export function resizeDetailHeaderFields(): void {
  requestAnimationFrame(() => {
    autoGrow(maybeById("d-title"), 220);
  });
}

export function handleChatKeydown(e: KeyboardEvent, inputId: string): void {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    sendAgentMessage(e, inputId);
  }
}

export function launchAskOpenClawForEmailBlocker(): void {
  if (
    !detailState.target ||
    detailState.target.mode !== "edit" ||
    detailState.target.kind !== "task" ||
    detailState.target.isQueuedCreate ||
    !detailState.target.id
  ) {
    toast("Save this task first to ask the Agent");
    return;
  }
  const taskId = detailState.target.id;
  const cached = (app.stateCache.allTasks || []).find((t) => t.id === taskId);
  const title = textareaEl("d-title").value.trim() || cached?.title || taskId;
  closeDetailModal(true);
  openChatSheet();
  const chatInput = textareaEl("chat-input");
  chatInput.value = `Block task "${title}" (${taskId}) until `;
  autoGrow(chatInput);
  setTimeout(() => {
    autoGrow(chatInput);
    chatInput.focus();
    chatInput.setSelectionRange(chatInput.value.length, chatInput.value.length);
  }, 60);
}

export function askOpenClawForEmailBlocker(): void {
  if (
    !detailState.target ||
    detailState.target.mode !== "edit" ||
    detailState.target.kind !== "task" ||
    detailState.target.isQueuedCreate ||
    !detailState.target.id
  ) {
    toast("Save this task first to ask the Agent");
    return;
  }
  if (app.isOffline) {
    toast("Asking the Agent requires a connection");
    return;
  }
  if (isDetailDirty()) {
    openDirtyExternalActionConfirm("ask_agent");
    return;
  }
  launchAskOpenClawForEmailBlocker();
}

export function buildPendingBlockerPayload(): PendingBlockerPayload | null {
  const depType = inputEl("b-type").value;
  if (!depType) return null;
  const payload = buildDependencyCreatePayload({
    depType,
    targetTaskId: depType === "task" ? detailState.selectedBlockerTaskId : null,
    targetProjectId:
      depType === "project"
        ? (document.getElementById("b-project") as HTMLSelectElement | null)?.value || null
        : null,
    unlockAt: depType === "date" ? inputEl("b-date").value : null,
    description: depType === "email" ? inputEl("b-email-desc").value : undefined,
    sourceQuery: depType === "email" ? inputEl("b-email-query").value : undefined,
    rearmOnComplete: depType === "email" ? !!maybeInputEl("b-email-rearm")?.checked : undefined,
    actor: app.activeUser,
  });
  return payload as PendingBlockerPayload | null;
}

let isSubmittingBlocker = false;

export function blockerPreviewLabel(payload: PendingBlockerPayload): string {
  if (payload.dep_type === "task") {
    return detailState.selectedBlockerTaskTitle || payload.target_task_id || "Task";
  }
  if (payload.dep_type === "project") {
    const p = (app.stateCache.projects || []).find((x) => x.id === payload.target_project_id);
    return p ? p.title : payload.target_project_id || "Project";
  }
  if (payload.dep_type === "date") {
    return `Until ${payload.unlock_at}`;
  }
  return payload.description || payload.source_query || "Email";
}

export async function quickCreateBlockerTask(): Promise<void> {
  if (isSubmittingBlocker) return;
  if (!detailState.target || detailState.target.kind !== "task") return;
  const title = (inputEl("b-task-search").value || "").trim();
  if (!title) {
    toast("Type a task name first");
    return;
  }
  const projId = selectEl("d-project").value || null;
  const scopeVal = selectEl("d-scope").value || app.activeUser;
  const priorityVal = selectEl("d-priority").value || "inherit";
  const dPlaceEl = document.getElementById("d-place") as HTMLSelectElement | null;
  const placeVal =
    dPlaceEl && dPlaceEl.value && dPlaceEl.value !== "inherit"
      ? dPlaceEl.value
      : undefined;

  // In Create mode (or editing an offline-queued draft), stage locally so Cancel/Esc leaves ZERO orphans!
  if (detailState.target.mode === "create" || detailState.target.isQueuedCreate || !detailState.target.id) {
    const depPayload: PendingBlockerPayload = {
      dep_type: "task_new",
      title,
      project_id: projId,
      scope: scopeVal,
      priority: priorityVal,
      ...(placeVal ? { place: placeVal } : {}),
      actor: app.activeUser,
    };
    const hint = quickBlockerContextHint();
    const label = hint ? `${title} · New task (${hint})` : `${title} · New task`;
    detailState.pendingBlockers.push({ payload: depPayload, label });
    if (detailState.target.isQueuedCreate) {
      const entry = app.outbox.find((o) => o.id === detailState.target?.id && o.kind === "create_task");
      if (entry) {
        entry.pendingBlockers = detailState.pendingBlockers.slice();
        saveOutbox();
      }
    }
    resetBlockerInputs();
    renderDetailBlockersRows();
    toast(`Staged "${title}" as new blocker`);
    return;
  }

  if (app.isOffline) {
    toast("Creating a new blocker task requires a connection");
    return;
  }
  const newTaskPayload = buildTaskCreatePayload({
    title,
    projectId: projId,
    scope: scopeVal,
    priority: priorityVal,
    place: placeVal || undefined,
    actor: app.activeUser,
  });

  const btn = maybeButtonEl("b-add-task-btn");
  isSubmittingBlocker = true;
  if (btn) {
    btn.disabled = true;
    btn.textContent = "…";
  }
  try {
    const createdTask = await api<Task>("/api/tasks", {
      method: "POST",
      body: JSON.stringify(newTaskPayload),
    });
    const depPayload: PendingBlockerPayload = {
      dep_type: "task",
      target_task_id: createdTask.id,
      actor: app.activeUser,
    };
    const taskId = detailState.target.id;
    const createdDep = await api<Dependency>(`/api/tasks/${encodeURIComponent(taskId)}/dependencies`, {
      method: "POST",
      body: JSON.stringify(depPayload),
    });
    detailState.blockers.push({
      id: createdDep && createdDep.id ? createdDep.id : "",
      task_id: taskId,
      dep_type: "task",
      description: (createdDep && createdDep.description) || createdTask.title || title,
      status: "pending",
    });
    resetBlockerInputs();
    renderDetailBlockersRows();
    toast(`Created "${title}" as blocker`);
    refresh();
  } catch (rawErr) {
    const err = rawErr as ApiError;
    if (isConnectivityError(err)) {
      setOffline(true);
      toast("Creating a new blocker task requires a connection");
    } else {
      toast(`Error: ${err.message}`);
    }
  } finally {
    isSubmittingBlocker = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = "+ Add";
    }
  }
}

export async function submitAddBlocker(): Promise<void> {
  if (isSubmittingBlocker) return;
  if (!detailState.target || detailState.target.kind !== "task") return;
  const depType = inputEl("b-type").value;
  if (depType === "task" && !detailState.selectedBlockerTaskId) {
    const typed = (inputEl("b-task-search").value || "").trim();
    if (typed) {
      await quickCreateBlockerTask();
      return;
    }
  }
  const payload = buildPendingBlockerPayload();
  if (!payload) {
    if (depType === "task") toast("Type a task name or pick an existing task");
    else if (depType === "project") toast("Select a project first");
    else if (depType === "date") toast("Pick a date first");
    else toast("Enter a description or Gmail query, or tap Ask Agent");
    return;
  }

  const label = blockerPreviewLabel(payload);

  // In Create mode or editing a locally queued create_task, stage locally just like Checklist items
  if (detailState.target.mode === "create" || detailState.target.isQueuedCreate || !detailState.target.id) {
    detailState.pendingBlockers.push({ payload, label });
    if (detailState.target.isQueuedCreate) {
      const entry = app.outbox.find((o) => o.id === detailState.target?.id && o.kind === "create_task");
      if (entry) {
        entry.pendingBlockers = detailState.pendingBlockers.slice();
        saveOutbox();
      }
    }
    resetBlockerInputs();
    renderDetailBlockersRows();
    return;
  }

  const taskId = detailState.target.id;
  if (app.isOffline) {
    enqueueAction({
      kind: "add_dependency",
      taskId,
      payload: payload as unknown as Record<string, unknown>,
    });
    detailState.pendingBlockers.push({ payload, label: `${label} (queued)` });
    resetBlockerInputs();
    renderDetailBlockersRows();
    toast("Blocker queued offline");
    render();
    return;
  }

  const btn = maybeButtonEl(`b-add-${depType}-btn`);
  isSubmittingBlocker = true;
  if (btn) {
    btn.disabled = true;
    btn.textContent = "…";
  }
  try {
    const created = await api<Dependency>(`/api/tasks/${encodeURIComponent(taskId)}/dependencies`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    detailState.blockers.push({
      id: created && created.id ? created.id : "",
      task_id: taskId,
      dep_type: payload.dep_type,
      description: (created && created.description) || label,
      source_query: (created && created.source_query) || payload.source_query || "",
      metadata: (created && created.metadata) || payload.metadata || {},
      status: "pending",
    });
    resetBlockerInputs();
    renderDetailBlockersRows();
    toast("Blocker added");
    refresh();
  } catch (rawErr) {
    const err = rawErr as ApiError;
    if (isConnectivityError(err)) {
      setOffline(true);
      enqueueAction({
        kind: "add_dependency",
        taskId,
        payload: payload as unknown as Record<string, unknown>,
      });
      detailState.pendingBlockers.push({ payload, label: `${label} (queued)` });
      resetBlockerInputs();
      renderDetailBlockersRows();
      toast("Blocker queued offline");
      render();
    } else {
      toast(`Error: ${err.message}`);
    }
  } finally {
    isSubmittingBlocker = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = "+ Add";
    }
  }
}

export { openClearBlockerConfirm };

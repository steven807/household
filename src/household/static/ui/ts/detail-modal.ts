/** Unified Create/Edit detail modal for Tasks and Projects, plus delete/confirm dialogs. */

import { hasLocalPushSubscription } from "./agent-live";
import { openExportModal } from "./export-modal";
import { hideOpenInAppBanner, openShareModal } from "./share";
import { clearBlocker, completeTask, refresh, reopenTask, updateProjectField } from "./actions";
import {
  buildProjectCreatePayload,
  buildProjectUpdatePayload,
  buildTaskCreatePayload,
  buildTaskGraphCreatePayload,
  buildTaskUpdatePayload,
} from "./payloads";
import {
  blockerPreviewLabel,
  buildPendingBlockerPayload,
  commitPendingTagInput,
  detailState,
  flushPendingChecklistOps,
  hideTagSuggestions,
  launchAskOpenClawForEmailBlocker,
  renderDetailBlockersList,
  renderDetailBlockersRows,
  renderDetailChecklist,
  renderDetailTags,
  resetBlockerInputs,
  resizeDetailHeaderFields,
  setBlockerType,
  setDetailTab,
  syncBlockerContextControls,
  syncLocalTaskUpdatedAt,
  toggleDownstreamPanel,
  updateDetailTabBadges,
} from "./detail-tabs";
import { byId, inputEl, maybeButtonEl, maybeById, maybeInputEl, selectEl, textareaEl } from "./dom";
import {
  escapeHtml,
  getTaskTags,
  idTag,
  isoToLocalInputValue,
  localInputValueToIso,
  readRepeatFromForm,
  renderMarkdown,
  writeRepeatToForm,
} from "./format";
import { openProjectTasks, render } from "./render";
import { app, getConfiguredPlaces, getSharedScopeName, hasActiveFilter, isFeatureEnabled, placeLabel, saveOutbox, toast } from "./state";
import { api, applyOutboxToView, enqueueAction, isConnectivityError, setOffline } from "./sync";
import type { ApiError, Project, Task } from "./types";

let detailScopeTouched = false;
let detailInitialRemindValue = "";

export function setDetailScopeTouched(val: boolean): void {
  detailScopeTouched = val;
}

export function defaultScopeForProject(projectId: string | null): string {
  if (projectId) {
    const proj = (app.stateCache.projects || []).find((p) => p.id === projectId);
    if (proj && (proj.scope || "").toLowerCase() === getSharedScopeName().toLowerCase()) {
      return getSharedScopeName();
    }
  }
  return app.activeUser;
}

export function syncPlaceControls(
  taskPlaceVal: string | null = null,
  projectPlaceVal: string | null = null
): void {
  const places = getConfiguredPlaces();
  const dpSel = document.getElementById("dp-place") as HTMLSelectElement | null;
  if (dpSel) {
    const prev = projectPlaceVal !== null ? projectPlaceVal : dpSel.value;
    dpSel.innerHTML =
      `<option value="">Anywhere</option>` +
      places
        .map((pl) => `<option value="${escapeHtml(pl.slug)}">${escapeHtml(pl.label)} only</option>`)
        .join("");
    dpSel.value = prev || "";
  }
  const dSel = document.getElementById("d-place") as HTMLSelectElement | null;
  if (dSel) {
    const prev = taskPlaceVal !== null ? taskPlaceVal : dSel.value;
    const projId = selectEl("d-project").value;
    const proj = projId ? (app.stateCache.projects || []).find((p) => p.id === projId) : null;
    const projPlace = proj && proj.place ? placeLabel(proj.place) : "Anywhere";
    const inheritLabel = projId ? `Project (${projPlace})` : "Anywhere";
    dSel.innerHTML =
      `<option value="inherit">${escapeHtml(inheritLabel)}</option>` +
      `<option value="any">Anywhere (override)</option>` +
      places
        .map((pl) => `<option value="${escapeHtml(pl.slug)}">${escapeHtml(pl.label)} only</option>`)
        .join("");
    dSel.value = prev || "inherit";
  }
}

function syncOpenProjectBtn(): void {
  const btn = maybeButtonEl("d-project-open-btn");
  if (!btn) return;
  const projId = selectEl("d-project").value;
  btn.disabled = !projId;
  const label = isListProject(projId) ? "Open list" : "Open project";
  btn.title = projId ? label : "No project selected";
  btn.setAttribute("aria-label", projId ? label : "No project selected");
}

function syncListItemChrome(isListItem: boolean): void {
  const deferWrap = maybeById("d-defer-wrap");
  const placeWrap = maybeById("d-place-wrap");
  const presenceOn = isFeatureEnabled("presence");
  if (deferWrap) deferWrap.style.display = isListItem ? "none" : "block";
  if (placeWrap) {
    placeWrap.style.display = presenceOn ? "" : "none";
    placeWrap.style.gridColumn = isListItem ? "1 / -1" : "";
  }
  const projLabel = document.querySelector<HTMLLabelElement>('label[for="d-project"]');
  if (projLabel) projLabel.textContent = isListItem ? "List" : "Project / List";
  syncOpenProjectBtn();
  const tabsBar = maybeById("d-tabs");
  if (tabsBar) tabsBar.style.gridTemplateColumns = isListItem ? "repeat(2, 1fr)" : "repeat(4, 1fr)";
  const blockersTab = document.querySelector<HTMLButtonElement>('#d-tabs .detail-tab[data-dtab="blockers"]');
  const scheduleTab = document.querySelector<HTMLButtonElement>('#d-tabs .detail-tab[data-dtab="schedule"]');
  if (blockersTab) blockersTab.style.display = isListItem ? "none" : "";
  if (scheduleTab) scheduleTab.style.display = isListItem ? "none" : "";
  if (isListItem && (detailState.activeTab === "blockers" || detailState.activeTab === "schedule")) {
    setDetailTab("notes");
  }
}

let initialDraftSig = "";
let detailInitialDoneState = false;
let detailPendingDoneState = false;
let deferManuallyEdited = false;
let lastAutoSyncedDefer = "";

function computeDetailDraftSig(): string {
  const target = detailState.target;
  if (!target) return "";
  const base = {
    kind: target.kind,
    mode: target.mode,
    title: textareaEl("d-title").value.trim(),
    notes: textareaEl("d-notes").value,
  };
  if (target.kind === "project") {
    const dpPlaceEl = document.getElementById("dp-place") as HTMLSelectElement | null;
    const dpDueEl = document.getElementById("dp-due") as HTMLInputElement | null;
    const dpDeferEl = document.getElementById("dp-defer") as HTMLInputElement | null;
    const dpTagsEl = document.getElementById("dp-tags") as HTMLInputElement | null;
    return JSON.stringify({
      ...base,
      scope: selectEl("dp-scope").value,
      priority: selectEl("dp-priority").value,
      type: selectEl("dp-type").value,
      status: selectEl("dp-status").value,
      place: dpPlaceEl ? dpPlaceEl.value : "",
      due: dpDueEl ? dpDueEl.value : "",
      defer: dpDeferEl ? dpDeferEl.value : "",
      tags: dpTagsEl ? dpTagsEl.value : "",
      repeat: maybeById("dp-repeat-freq") ? readRepeatFromForm("dp") : null,
    });
  }
  const dPlaceEl = document.getElementById("d-place") as HTMLSelectElement | null;
  const dStatusEl = document.getElementById("d-status") as HTMLSelectElement | null;
  const taskState: Record<string, unknown> = {
    ...base,
    done: detailPendingDoneState,
    scope: selectEl("d-scope").value,
    priority: selectEl("d-priority").value,
    status: dStatusEl ? dStatusEl.value : "todo",
    project: selectEl("d-project").value,
    due: inputEl("d-due").value,
    defer: inputEl("d-defer").value,
    remind: inputEl("d-remind").value,
    place: dPlaceEl ? dPlaceEl.value : "",
    repeat: readRepeatFromForm("d"),
    tags: detailState.tags.slice(),
  };
  if (target.mode === "create") {
    taskState.checklist = detailState.checklist;
    taskState.checklistOrdered = detailState.checklistOrdered;
    taskState.pendingBlockers = detailState.pendingBlockers;
  }
  return JSON.stringify(taskState);
}

export function isDetailDirty(): boolean {
  if (!detailState.target) return false;
  return computeDetailDraftSig() !== initialDraftSig;
}

export function syncDetailSaveButtonLabel(): void {
  const saveBtn = maybeButtonEl("d-save-btn");
  if (!saveBtn || isSubmittingDetail) return;
  const target = detailState.target;
  if (!target || target.mode !== "create") {
    saveBtn.textContent = "Save";
    return;
  }
  const uiKind = selectEl("d-kind").value;
  if (uiKind === "list") {
    saveBtn.textContent = "Create List";
  } else if (uiKind === "project") {
    saveBtn.textContent = "Create Project";
  } else {
    saveBtn.textContent = isListProject(selectEl("d-project").value) ? "Create Item" : "Create Task";
  }
}

function renderDetailCompleteButton(show: boolean): void {
  const btn = maybeButtonEl("d-complete-btn");
  if (!btn) return;
  if (!show) {
    btn.style.display = "none";
    return;
  }
  const isDone = detailPendingDoneState;
  btn.style.display = "inline-flex";
  btn.classList.toggle("is-done", isDone);
  btn.setAttribute("aria-pressed", isDone ? "true" : "false");
  const label = isDone ? "Reopen task" : "Mark done";
  btn.setAttribute("aria-label", label);
  btn.title = label;
}

export function toggleCompleteFromDetail(): void {
  const target = detailState.target;
  if (!target || target.mode !== "edit" || target.kind !== "task" || !target.id || target.isQueuedCreate) return;
  detailPendingDoneState = !detailPendingDoneState;
  renderDetailCompleteButton(true);
}

export function openDirtyExternalActionConfirm(action: "ask_agent" | "explode_checklist"): void {
  const target = detailState.target;
  if (!target || !target.id) return;
  detailState.pendingConfirmAction = {
    type: "dirty_external_action",
    id: target.id,
    externalAction: action,
  };
  const confirmTitle = byId("confirm-title");
  confirmTitle.textContent = "Unsaved changes";
  confirmTitle.style.color = "var(--text)";
  byId("confirm-message").textContent =
    action === "ask_agent"
      ? "Save your edits before opening the Agent, or discard them and continue?"
      : "Save your edits before turning this checklist into a project, or discard them and continue?";
  byId("confirm-cascade-wrap").style.display = "none";
  const cancelBtn = maybeButtonEl("confirm-cancel-btn");
  if (cancelBtn) cancelBtn.textContent = "Cancel";
  const secBtn = maybeButtonEl("confirm-secondary-btn");
  if (secBtn) {
    secBtn.textContent = "Discard & Continue";
    secBtn.style.display = "inline-block";
  }
  const btn = maybeButtonEl("confirm-primary-btn");
  if (btn) {
    btn.textContent = "Save & Continue";
    btn.style.background = "var(--accent)";
  }
  byId("confirm-modal").classList.add("open");
}

function localYmdOffset(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseLocalYmd(ymd: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || "").trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatDateToYmd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addDaysYmd(ymd: string, days: number): string {
  const d = parseLocalYmd(ymd);
  if (!d) return "";
  d.setDate(d.getDate() + days);
  return formatDateToYmd(d);
}

function addIntervalYmd(ymd: string, freq: string, interval: number): string {
  const d = parseLocalYmd(ymd);
  if (!d) return "";
  const n = Math.max(1, interval || 1);
  if (freq === "daily") {
    d.setDate(d.getDate() + n);
    return formatDateToYmd(d);
  }
  if (freq === "weekly") {
    d.setDate(d.getDate() + n * 7);
    return formatDateToYmd(d);
  }
  const origDay = d.getDate();
  if (freq === "monthly") {
    const totalMonths = d.getFullYear() * 12 + d.getMonth() + n;
    const targetYear = Math.floor(totalMonths / 12);
    const targetMonth = totalMonths % 12;
    const maxDay = new Date(targetYear, targetMonth + 1, 0).getDate();
    return formatDateToYmd(new Date(targetYear, targetMonth, Math.min(origDay, maxDay)));
  }
  if (freq === "yearly") {
    const targetYear = d.getFullYear() + n;
    const targetMonth = d.getMonth();
    const maxDay = new Date(targetYear, targetMonth + 1, 0).getDate();
    return formatDateToYmd(new Date(targetYear, targetMonth, Math.min(origDay, maxDay)));
  }
  return ymd;
}

function formatShortHumanDate(ymd: string): string {
  const d = parseLocalYmd(ymd);
  if (!d) return ymd;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function daysBetweenYmd(earlier: string, later: string): number {
  const a = parseLocalYmd(earlier);
  const b = parseLocalYmd(later);
  if (!a || !b) return 0;
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

function syncRepeatPreview(): void {
  const previewEl = maybeById("d-repeat-preview");
  if (!previewEl) return;
  const freq = selectEl("d-repeat-freq").value;
  if (!freq || freq === "none") {
    previewEl.style.display = "none";
    previewEl.textContent = "";
    return;
  }
  const interval = Math.max(1, parseInt(inputEl("d-repeat-interval").value || "1", 10) || 1);
  const mode = selectEl("d-repeat-mode").value || "schedule";
  const leadDays = Math.max(0, parseInt(inputEl("d-repeat-lead").value || "0", 10) || 0);
  const endEl = document.getElementById("d-repeat-end") as HTMLInputElement | null;
  const endsOn = (endEl?.value || "").trim();
  const due = maybeInputEl("d-due")?.value || "";
  const defer = maybeInputEl("d-defer")?.value || "";
  const today = localYmdOffset(0);

  const freqUnitMap: Record<string, [string, string]> = {
    daily: ["daily", "days"],
    weekly: ["weekly", "weeks"],
    monthly: ["monthly", "months"],
    yearly: ["yearly", "years"],
  };
  const [singleLabel, pluralUnit] = freqUnitMap[freq] || [freq, `${freq}s`];
  const freqText = interval === 1 ? singleLabel : `every ${interval} ${pluralUnit}`;

  let visibilityPart = "Visible now";
  if (defer && defer > today) {
    if (due && defer < due) {
      const early = daysBetweenYmd(defer, due);
      visibilityPart = `Hidden until ${formatShortHumanDate(defer)} (${early}d early)`;
    } else {
      visibilityPart = `Hidden until ${formatShortHumanDate(defer)}`;
    }
  }

  let repeatPart = `Repeats ${freqText}`;
  if (!due) {
    repeatPart = `Repeats ${freqText} · Set a due date to preview next repeat`;
  } else {
    const nextDue = addIntervalYmd(due, freq, interval);
    if (endsOn && nextDue > endsOn) {
      repeatPart = `Repeats ${freqText} (ends after ${formatShortHumanDate(due)})`;
    } else if (mode === "after_completion") {
      repeatPart = `Repeats ${freqText} after completion`;
    } else if (defer && defer > today && leadDays === 0) {
      repeatPart = `Repeats ${freqText} (next: ${formatShortHumanDate(nextDue)})`;
    } else if (leadDays === 0) {
      repeatPart = `Future repeats hidden until due date (next: ${formatShortHumanDate(nextDue)})`;
    } else {
      repeatPart = `Future repeats show ${leadDays}d early (next due: ${formatShortHumanDate(nextDue)})`;
    }
  }

  previewEl.textContent = `${visibilityPart} · ${repeatPart}`;
  previewEl.style.display = "block";
}

function maybeAutoSyncDeferFromRepeat(): void {
  const dueEl = maybeInputEl("d-due");
  const deferEl = maybeInputEl("d-defer");
  if (!dueEl || !deferEl) return;
  const freq = selectEl("d-repeat-freq").value;
  if (!freq || freq === "none") return;
  if (deferManuallyEdited) return;
  if (deferEl.value && deferEl.value !== lastAutoSyncedDefer) return;
  const due = dueEl.value;
  if (!due) return;
  const leadDays = Math.max(0, parseInt(inputEl("d-repeat-lead").value || "0", 10) || 0);
  const candidate = addDaysYmd(due, -leadDays);
  const nextDefer = candidate > localYmdOffset(0) ? candidate : "";
  deferEl.value = nextDefer;
  lastAutoSyncedDefer = nextDefer;
}

function syncHideUntilDueUI(): void {
  const dueEl = maybeInputEl("d-due");
  const deferEl = maybeInputEl("d-defer");
  const wrap = maybeById("d-also-due-wrap");
  const cb = maybeInputEl("d-also-due");
  const hideWrap = maybeById("d-hide-until-due-wrap");
  const hideCb = maybeInputEl("d-hide-until-due");
  const sameBtn = maybeById("d-due-same-btn");
  if (!dueEl || !deferEl) return;
  const due = dueEl.value;
  const defer = deferEl.value;
  if (wrap) wrap.style.display = defer ? "flex" : "none";
  if (cb) cb.checked = Boolean(defer && due === defer);
  if (hideWrap) hideWrap.style.display = due ? "flex" : "none";
  if (hideCb) hideCb.checked = Boolean(due && defer === due);
  if (sameBtn) sameBtn.style.display = defer && due !== defer ? "inline" : "none";
  syncRepeatPreview();
}

export function setDetailDueQuick(days: number): void {
  const dueEl = maybeInputEl("d-due");
  if (!dueEl) return;
  dueEl.value = localYmdOffset(days);
  onDetailDueChange();
}

export function setDetailDeferQuick(days: number): void {
  const deferEl = maybeInputEl("d-defer");
  if (!deferEl) return;
  const cb = maybeInputEl("d-also-due");
  const dueEl = maybeInputEl("d-due");
  const prevDefer = deferEl.value;
  const wasSynced = Boolean(cb?.checked || (prevDefer && dueEl && dueEl.value === prevDefer));
  const nextDefer = localYmdOffset(days);
  deferEl.value = nextDefer;
  deferManuallyEdited = true;
  lastAutoSyncedDefer = "";
  if (wasSynced && dueEl) {
    dueEl.value = nextDefer;
  }
  syncHideUntilDueUI();
  updateDetailTabBadges();
}

export function setBlockerDateQuick(days: number): void {
  const bDateEl = maybeInputEl("b-date");
  if (!bDateEl) return;
  bDateEl.value = localYmdOffset(days);
}

export function onDetailDeferChange(): void {
  const dueEl = maybeInputEl("d-due");
  const deferEl = maybeInputEl("d-defer");
  const cb = maybeInputEl("d-also-due");
  if (!dueEl || !deferEl) return;
  deferManuallyEdited = true;
  lastAutoSyncedDefer = "";
  if (cb?.checked) {
    dueEl.value = deferEl.value;
  }
  syncHideUntilDueUI();
  updateDetailTabBadges();
}

export function onToggleAlsoDue(checked: boolean): void {
  const dueEl = maybeInputEl("d-due");
  const deferEl = maybeInputEl("d-defer");
  if (!dueEl || !deferEl) return;
  const defer = deferEl.value;
  if (checked && defer) {
    dueEl.value = defer;
  } else if (!checked && defer && dueEl.value === defer) {
    dueEl.value = "";
  }
  syncHideUntilDueUI();
  updateDetailTabBadges();
}

export function onToggleHideUntilDue(checked: boolean): void {
  const dueEl = maybeInputEl("d-due");
  const deferEl = maybeInputEl("d-defer");
  if (!dueEl || !deferEl) return;
  const due = dueEl.value;
  if (checked && due) {
    deferEl.value = due;
    deferManuallyEdited = false;
    lastAutoSyncedDefer = due;
  } else if (!checked && due && deferEl.value === due) {
    deferEl.value = "";
    deferManuallyEdited = true;
    lastAutoSyncedDefer = "";
  }
  syncHideUntilDueUI();
  updateDetailTabBadges();
}

export function onDetailDueChange(): void {
  maybeAutoSyncDeferFromRepeat();
  syncHideUntilDueUI();
  updateDetailTabBadges();
}

export function onDetailRepeatChange(): void {
  maybeAutoSyncDeferFromRepeat();
  syncHideUntilDueUI();
  updateDetailTabBadges();
}

export function copyDeferToDue(): void {
  const dueEl = maybeInputEl("d-due");
  const deferEl = maybeInputEl("d-defer");
  if (!dueEl || !deferEl || !deferEl.value) return;
  dueEl.value = deferEl.value;
  syncHideUntilDueUI();
  updateDetailTabBadges();
}

async function syncRemindWarningUI(): Promise<void> {
  const warnEl = maybeById("d-remind-warn");
  const remindEl = maybeInputEl("d-remind");
  if (!warnEl || !remindEl) return;
  const val = remindEl.value.trim();
  if (!val) {
    warnEl.style.display = "none";
    return;
  }
  const hasSub = await hasLocalPushSubscription();
  if (remindEl.value.trim() !== val) return;
  warnEl.style.display = hasSub ? "none" : "block";
}

export function onDetailRemindChange(): void {
  updateDetailTabBadges();
  syncRemindWarningUI();
}

export function onDetailProjectChange(): void {
  syncPriorityInheritLabel();
  syncPlaceControls();
  const projId = selectEl("d-project").value;
  const inList = isListProject(projId);
  if (detailState.target && detailState.target.kind === "task") {
    syncListItemChrome(inList);
  }
  if (detailState.target && detailState.target.mode === "create") {
    if (!detailScopeTouched) {
      selectEl("d-scope").value = defaultScopeForProject(projId);
    }
    if (detailState.target.kind === "task") {
      const taskOpt = selectEl("d-kind").querySelector<HTMLOptionElement>('option[value="task"]');
      if (taskOpt) taskOpt.textContent = inList ? "Item" : "Task";
      byId("detail-heading").textContent = "Add";
      textareaEl("d-title").placeholder = inList ? "Item name" : "What needs to happen?";
    }
    syncDetailSaveButtonLabel();
  }
}

export function setDetailPriority(val: string): void {
  const sel = selectEl("d-priority");
  const projId = selectEl("d-project").value;
  const desired = val || "inherit";
  syncPriorityInheritLabel();
  sel.value = !projId && desired === "inherit" ? "medium" : desired;
}

export function syncPriorityInheritLabel(): void {
  const projId = selectEl("d-project").value;
  const sel = selectEl("d-priority");
  const inheritOpt = sel.querySelector<HTMLOptionElement>('option[value="inherit"]');
  let projPrio = "medium";
  if (projId) {
    const proj = (app.stateCache.projects || []).find((p) => p.id === projId);
    projPrio = (proj && proj.priority ? proj.priority : "medium").toLowerCase();
  }
  if (inheritOpt) {
    if (projId) {
      const shortLabel = projPrio === "high" ? "High" : projPrio === "low" ? "Low" : "Med";
      inheritOpt.textContent = `${isListProject(projId) ? "List" : "Project"} (${shortLabel})`;
      inheritOpt.hidden = false;
      inheritOpt.disabled = false;
    } else {
      inheritOpt.hidden = true;
      inheritOpt.disabled = true;
      if (sel.value === "inherit") {
        sel.value = "medium";
      }
    }
  }
}

let notesEditing = true;

export function toggleNotesEdit(forceEdit: boolean | null = null): void {
  const textarea = textareaEl("d-notes");
  const preview = byId("d-notes-preview");
  const btn = byId("d-notes-toggle");
  const hasNotes = Boolean(textarea.value.trim());

  notesEditing = forceEdit !== null ? forceEdit : !notesEditing;
  if (!hasNotes) notesEditing = true;

  if (notesEditing) {
    preview.style.display = "none";
    textarea.style.display = "block";
    btn.style.display = hasNotes ? "inline-block" : "none";
    btn.textContent = "Preview";
  } else {
    preview.innerHTML = renderMarkdown(textarea.value);
    preview.style.display = "block";
    textarea.style.display = "none";
    btn.style.display = "inline-block";
    btn.textContent = "Edit";
  }
}

export function visibleProjectsForUser(includeProjectId: string | null = null): Project[] {
  const me = app.activeUser.toLowerCase();
  return (app.stateCache.projects || []).filter((p) => {
    const s = (p.scope || "").toLowerCase();
    return s === me || s === "shared" || Boolean(includeProjectId && p.id === includeProjectId);
  });
}

export function isListProject(projectId: string | null | undefined): boolean {
  if (!projectId) return false;
  const proj = (app.stateCache.projects || []).find((p) => p.id === projectId);
  return Boolean(proj && proj.status === "list");
}

export function onDetailProjectTypeChange(): void {
  const isList = selectEl("dp-type").value === "list";
  byId("dp-status-wrap").style.display = isList ? "none" : "block";
  const typeWrap = byId("dp-type-wrap");
  typeWrap.style.gridColumn = isList ? "1 / -1" : "";
  if (detailState.target && detailState.target.mode === "edit" && detailState.target.kind === "project") {
    const id = detailState.target.id || "";
    byId("detail-heading").innerHTML = `${isList ? "List" : "Project"}${idTag(id)}`;
    textareaEl("d-title").placeholder = isList ? "List name" : "Project name";
  }
}

export function syncUnifiedKind(): void {
  if (!detailState.target || detailState.target.mode !== "create") return;
  const uiKind = selectEl("d-kind").value;
  const isProjLike = uiKind === "project" || uiKind === "list";
  detailState.target.kind = isProjLike ? "project" : "task";
  byId("detail-heading").textContent = "Add";
  const taskOpt = selectEl("d-kind").querySelector<HTMLOptionElement>('option[value="task"]');
  if (uiKind === "list") {
    if (taskOpt) taskOpt.textContent = "Task";
    selectEl("dp-type").value = "list";
    textareaEl("d-title").placeholder = "List name";
  } else if (uiKind === "project") {
    if (taskOpt) taskOpt.textContent = "Task";
    selectEl("dp-type").value = "project";
    selectEl("dp-status").value = "active";
    textareaEl("d-title").placeholder = "Project name";
  } else {
    const inList = isListProject(selectEl("d-project").value);
    if (taskOpt) taskOpt.textContent = inList ? "Item" : "Task";
    textareaEl("d-title").placeholder = inList ? "Item name" : "What needs to happen?";
    syncListItemChrome(inList);
  }
  byId("d-task-quick-props").style.display = isProjLike ? "none" : "block";
  byId("d-project-meta-fields").style.display = isProjLike ? "grid" : "none";
  byId("dp-type-wrap").style.display = "none";
  byId("dp-status-wrap").style.display = "none";
  const dpBlockersWrapCreate = maybeById("dp-blockers-wrap");
  if (dpBlockersWrapCreate) dpBlockersWrapCreate.style.display = "none";
  if (isProjLike) setDetailTab("notes");
  syncBlockerContextControls();
  syncDetailSaveButtonLabel();
}

export async function undoLastRepeatCompletion(): Promise<void> {
  if (
    !detailState.target ||
    detailState.target.mode !== "edit" ||
    detailState.target.kind !== "task" ||
    !detailState.target.id
  ) {
    return;
  }
  const taskId = detailState.target.id;
  closeDetailModal(true);
  await reopenTask(taskId);
}

export function openAddModal(forcedKind: string | null = null, preselectedProjectId: string | null = null): void {
  const inferredProjectId =
    preselectedProjectId || (!forcedKind && app.filterState.projectId ? app.filterState.projectId : null);
  const inferredTags = !forcedKind && app.filterState.tags.length ? app.filterState.tags.slice() : [];
  const uiKind =
    forcedKind ||
    (hasActiveFilter()
      ? "task"
      : app.activeTab === "browse"
        ? "project"
        : "task");
  const kind: "task" | "project" = uiKind === "project" || uiKind === "list" ? "project" : "task";
  detailState.target = { mode: "create", kind, id: null };
  byId("d-kind-wrap").style.display = "block";
  selectEl("d-kind").value = uiKind;
  byId("d-delete-btn").style.display = "none";
  detailInitialDoneState = false;
  detailPendingDoneState = false;
  renderDetailCompleteButton(false);
  const dpTasksBtn = maybeById("dp-tasks-btn");
  if (dpTasksBtn) dpTasksBtn.style.display = "none";
  const dShareBtn = maybeById("d-share-btn");
  if (dShareBtn) dShareBtn.style.display = "none";
  byId("detail-heading").textContent = "Add";
  textareaEl("d-title").value = "";
  textareaEl("d-notes").value = "";
  toggleNotesEdit(true);
  const warnBox = byId("d-warnings");
  warnBox.innerHTML = "";
  warnBox.classList.remove("visible");

  // Project fields
  selectEl("dp-scope").value = app.activeUser;
  selectEl("dp-priority").value = "medium";
  selectEl("dp-type").value = uiKind === "list" ? "list" : "project";
  selectEl("dp-status").value = "active";
  byId("dp-type-wrap").style.display = "none";
  byId("dp-status-wrap").style.display = "none";
  const dpBlockersWrapCreate = maybeById("dp-blockers-wrap");
  if (dpBlockersWrapCreate) dpBlockersWrapCreate.style.display = "none";
  const dpDueCreate = maybeInputEl("dp-due");
  if (dpDueCreate) dpDueCreate.value = "";
  const dpDeferCreate = maybeInputEl("dp-defer");
  if (dpDeferCreate) dpDeferCreate.value = "";
  const dpTagsCreate = maybeInputEl("dp-tags");
  if (dpTagsCreate) dpTagsCreate.value = "";
  if (maybeById("dp-repeat-freq")) writeRepeatToForm("dp", null);

  // Task fields
  const projSel = selectEl("d-project");
  projSel.innerHTML =
    `<option value="">None</option>` +
    visibleProjectsForUser(inferredProjectId)
      .map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.title)} (${escapeHtml(p.scope)})</option>`)
      .join("");
  projSel.value = inferredProjectId || "";
  detailScopeTouched = false;
  selectEl("d-scope").value = defaultScopeForProject(inferredProjectId);
  setDetailPriority("inherit");
  const dStatusCreateEl = document.getElementById("d-status") as HTMLSelectElement | null;
  if (dStatusCreateEl) dStatusCreateEl.value = "todo";
  syncPlaceControls("inherit", "");
  syncListItemChrome(isListProject(inferredProjectId));
  inputEl("d-defer").value = "";
  inputEl("d-due").value = "";
  deferManuallyEdited = false;
  lastAutoSyncedDefer = "";
  inputEl("d-remind").value = "";
  detailInitialRemindValue = "";
  syncRemindWarningUI();
  writeRepeatToForm("d", null);
  syncHideUntilDueUI();
  const lastDoneRow = maybeById("d-last-done-row");
  if (lastDoneRow) lastDoneRow.style.display = "none";
  detailState.pendingBlockers = [];
  resetBlockerInputs();
  setBlockerType("task");
  renderDetailBlockersList(null);
  detailState.checklist = [];
  detailState.editingChecklistIdx = null;
  detailState.checklistOrdered = false;
  detailState.tags = inferredTags;
  renderDetailTags();
  const tagAddInp = maybeInputEl("d-tag-input");
  if (tagAddInp) tagAddInp.value = "";
  hideTagSuggestions();
  const chkNew = textareaEl("d-checklist-new");
  chkNew.value = "";
  chkNew.style.height = "";
  renderDetailChecklist();
  setDetailTab("notes");
  updateDetailTabBadges();
  syncUnifiedKind();

  hideOpenInAppBanner();
  byId("detail-modal").classList.add("open");
  initialDraftSig = computeDetailDraftSig();
  resizeDetailHeaderFields();
  setTimeout(() => textareaEl("d-title").focus(), 40);
}

export function openDetailModal(
  kind: "task" | "project",
  id: string,
  opts: { expandDownstream?: boolean } = {}
): void {
  const { projList, nextList, blockedList, doneList } = applyOutboxToView(
    app.stateCache.projects || [],
    app.stateCache.nextActions || [],
    app.stateCache.blockedTasks || [],
    app.stateCache.completedTasks || []
  );
  const foundProject = kind === "project" ? projList.find((p) => p.id === id) : undefined;
  const foundTask =
    kind === "task"
      ? nextList.find((t) => t.id === id) ||
        blockedList.find((t) => t.id === id) ||
        doneList.find((t) => t.id === id) ||
        (app.stateCache.allTasks || []).find((t) => t.id === id)
      : undefined;
  const item = kind === "project" ? foundProject : foundTask;
  if (!item) {
    toast("Item not found");
    return;
  }
  const isQueuedCreate = Boolean(id && String(id).startsWith("q-"));
  detailState.target = {
    mode: "edit",
    kind,
    id,
    isQueuedCreate,
    loadedUpdatedAt: item.updated_at || null,
  };
  byId("d-kind-wrap").style.display = "none";
  byId("d-delete-btn").style.display = "inline-block";
  const isEditingList = kind === "project" && item.status === "list";
  const isListTask = kind === "task" && isListProject((item as Task).project_id);
  byId("detail-heading").innerHTML =
    `${isEditingList ? "List" : kind === "project" ? "Project" : isListTask ? "Item" : "Task"}${idTag(id)}`;
  const dTitleEl = textareaEl("d-title");
  dTitleEl.placeholder = isEditingList
    ? "List name"
    : kind === "project"
      ? "Project name"
      : isListTask
        ? "Item name"
        : "What needs to happen?";
  dTitleEl.value = item.title || "";
  const notesText = (item.metadata && item.metadata.notes) || item.description || "";
  textareaEl("d-notes").value = notesText;
  toggleNotesEdit(!notesText.trim());
  const warnBox = byId("d-warnings");
  const warnings = kind === "task" ? (item as Task).constraint_warnings || [] : [];
  if (warnings.length) {
    warnBox.innerHTML = warnings.map((w) => `<div>⚠ ${escapeHtml(w)}</div>`).join("");
    warnBox.classList.add("visible");
  } else {
    warnBox.innerHTML = "";
    warnBox.classList.remove("visible");
  }
  const taskQuickProps = byId("d-task-quick-props");
  const projMetaFields = byId("d-project-meta-fields");
  const dpTasksBtn = maybeById("dp-tasks-btn");
  if (kind === "task") {
    const taskItem = item as Task;
    const isDone = taskItem.status === "done";
    detailInitialDoneState = isDone;
    detailPendingDoneState = isDone;
    renderDetailCompleteButton(!isQueuedCreate);
    if (dpTasksBtn) dpTasksBtn.style.display = "none";
    const dShareBtnTask = maybeById("d-share-btn");
    if (dShareBtnTask) dShareBtnTask.style.display = !isQueuedCreate ? "inline-flex" : "none";
    taskQuickProps.style.display = "block";
    projMetaFields.style.display = "none";
    const projSel = selectEl("d-project");
    projSel.innerHTML =
      `<option value="">None</option>` +
      visibleProjectsForUser(taskItem.project_id)
        .map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.title)} (${escapeHtml(p.scope)})</option>`)
        .join("");
    projSel.value = taskItem.project_id || "";
    selectEl("d-scope").value = taskItem.scope || app.activeUser;
    setDetailPriority(taskItem.priority || "inherit");
    const dStatusEditEl = document.getElementById("d-status") as HTMLSelectElement | null;
    if (dStatusEditEl) dStatusEditEl.value = taskItem.status === "on_hold" ? "on_hold" : "todo";
    syncPlaceControls(taskItem.place || "inherit", null);
    syncListItemChrome(isListTask);
    const today = localYmdOffset(0);
    const rawTaskDefer = (taskItem.defer_until || "").slice(0, 10);
    const activeTaskDefer = rawTaskDefer && rawTaskDefer >= today ? rawTaskDefer : "";
    inputEl("d-defer").value = activeTaskDefer;
    inputEl("d-due").value = (taskItem.due_at || "").slice(0, 10);
    deferManuallyEdited = Boolean(activeTaskDefer);
    lastAutoSyncedDefer = "";
    const remindInputVal = isoToLocalInputValue(taskItem.remind_at);
    inputEl("d-remind").value = remindInputVal;
    detailInitialRemindValue = remindInputVal;
    syncRemindWarningUI();
    writeRepeatToForm("d", taskItem.recurrence);
    syncHideUntilDueUI();
    const lastDoneRow = maybeById("d-last-done-row");
    const lastDoneText = maybeById("d-last-done-text");
    const undoRollBtn = maybeById("d-undo-roll-btn");
    if (lastDoneRow && lastDoneText && undoRollBtn) {
      if (taskItem.last_completed_at) {
        lastDoneText.textContent = `Last done: ${taskItem.last_completed_at.slice(0, 10)}`;
        undoRollBtn.style.display = taskItem.can_undo_roll ? "inline-block" : "none";
        lastDoneRow.style.display = "flex";
      } else {
        lastDoneRow.style.display = "none";
      }
    }
    const queuedEntry = isQueuedCreate ? app.outbox.find((o) => o.id === id && o.kind === "create_task") : null;
    detailState.pendingBlockers =
      queuedEntry && Array.isArray(queuedEntry.pendingBlockers)
        ? queuedEntry.pendingBlockers.map((pb) => ({
            payload: pb.payload || (pb as unknown as { dep_type: string }),
            label: (pb as unknown as { label?: string }).label || "",
          }))
        : [];
    resetBlockerInputs();
    setBlockerType("task");
    renderDetailBlockersList(taskItem);
    if (opts && opts.expandDownstream) {
      toggleDownstreamPanel(true);
    }
    const rawList = taskItem.metadata && Array.isArray(taskItem.metadata.checklist) ? taskItem.metadata.checklist : [];
    detailState.checklist = rawList
      .map((i) => ({ id: String(i.id || ""), text: String(i.text || ""), done: Boolean(i.done) }))
      .filter((i) => i.text);
    detailState.checklistOrdered = Boolean(taskItem.metadata && taskItem.metadata.checklist_ordered);
    detailState.tags = Array.isArray(taskItem.own_tags) ? taskItem.own_tags.slice() : getTaskTags(taskItem);
    renderDetailTags();
    const tagEditInp = maybeInputEl("d-tag-input");
    if (tagEditInp) tagEditInp.value = "";
    hideTagSuggestions();
    const chkEdit = textareaEl("d-checklist-new");
    chkEdit.value = "";
    chkEdit.style.height = "";
    renderDetailChecklist();
    updateDetailTabBadges();

    // Smart default tab: Checklist for checklist/grocery tasks, Blockers if blocked with no detailed notes, else Notes
    const hasDetailedNotes = Boolean(notesText.trim());
    if (detailState.checklist.length > 0) {
      setDetailTab("checklist");
    } else if (!hasDetailedNotes && (taskItem.blockers || []).length > 0) {
      setDetailTab("blockers");
    } else {
      setDetailTab("notes");
    }
  } else {
    const projItem = item as Project;
    detailInitialDoneState = false;
    detailPendingDoneState = false;
    renderDetailCompleteButton(false);
    taskQuickProps.style.display = "none";
    projMetaFields.style.display = "grid";
    selectEl("dp-scope").value = projItem.scope || app.activeUser;
    selectEl("dp-priority").value = projItem.priority || "medium";
    syncPlaceControls(null, projItem.place || "");
    const dpDueEdit = maybeInputEl("dp-due");
    if (dpDueEdit) dpDueEdit.value = (projItem.due_at || "").slice(0, 10);
    const dpDeferEdit = maybeInputEl("dp-defer");
    if (dpDeferEdit) {
      const today = localYmdOffset(0);
      const rawProjDefer = (projItem.defer_until || "").slice(0, 10);
      dpDeferEdit.value = rawProjDefer && rawProjDefer >= today ? rawProjDefer : "";
    }
    const dpTagsEdit = maybeInputEl("dp-tags");
    if (dpTagsEdit) {
      dpTagsEdit.value = Array.isArray(projItem.tags)
        ? projItem.tags.map((t) => `#${t}`).join(" ")
        : "";
    }
    if (maybeById("dp-repeat-freq")) writeRepeatToForm("dp", projItem.recurrence);
    const isList = projItem.status === "list";
    selectEl("dp-type").value = isList ? "list" : "project";
    selectEl("dp-status").value = isList ? "active" : projItem.status || "active";
    byId("dp-type-wrap").style.display = "block";
    byId("dp-type-wrap").style.gridColumn = isList ? "1 / -1" : "";
    byId("dp-status-wrap").style.display = isList ? "none" : "block";
    const dShareBtnProj = maybeById("d-share-btn");
    if (dShareBtnProj) {
      dShareBtnProj.style.display = !isQueuedCreate ? "inline-flex" : "none";
    }
    if (dpTasksBtn) {
      if (!isQueuedCreate) {
        const openCount = (app.stateCache.allTasks || []).filter(
          (t) =>
            t.project_id === projItem.id &&
            (t.status === "todo" || t.status === "in_progress" || t.status === "on_hold")
        ).length;
        dpTasksBtn.textContent = `${projItem.status === "list" ? "Items" : "Tasks"} (${openCount})`;
        dpTasksBtn.style.display = "inline-block";
      } else {
        dpTasksBtn.style.display = "none";
      }
    }
    const dpBlockersWrap = maybeById("dp-blockers-wrap");
    if (dpBlockersWrap) {
      if (!isQueuedCreate && !isList) {
        dpBlockersWrap.style.display = "block";
        renderProjectBlockers(projItem);
      } else {
        dpBlockersWrap.style.display = "none";
      }
    }
    const downstreamBtn = maybeById("d-downstream-btn");
    if (downstreamBtn) downstreamBtn.style.display = "none";
    toggleDownstreamPanel(false);
    setDetailTab("notes");
  }
  syncBlockerContextControls();
  syncDetailSaveButtonLabel();
  hideOpenInAppBanner();
  byId("detail-modal").classList.add("open");
  initialDraftSig = computeDetailDraftSig();
  resizeDetailHeaderFields();
}

export function openShareFromDetailModal(): void {
  if (!detailState.target || detailState.target.mode !== "edit" || !detailState.target.id) return;
  openShareModal(detailState.target.kind, detailState.target.id);
}

export function openExportFromProjectModal(): void {
  if (!detailState.target || detailState.target.kind !== "project" || !detailState.target.id) return;
  openExportModal(detailState.target.id);
}

export function openTasksFromProjectModal(): void {
  if (!detailState.target || detailState.target.kind !== "project" || !detailState.target.id) return;
  const pid = detailState.target.id;
  closeDetailModal(true);
  openProjectTasks(pid);
}

export function syncProjectBlockerInput(): void {
  const kind = (document.getElementById("dp-blocker-type") as HTMLSelectElement | null)?.value || "project";
  const pEl = maybeById("dp-blocker-project");
  const tEl = maybeById("dp-blocker-task");
  const dEl = maybeById("dp-blocker-date");
  if (pEl) pEl.style.display = kind === "project" ? "" : "none";
  if (tEl) tEl.style.display = kind === "task" ? "" : "none";
  if (dEl) dEl.style.display = kind === "date" ? "" : "none";
}

export function renderProjectBlockers(proj: Project): void {
  const listEl = maybeById("dp-blockers-list");
  if (!listEl) return;
  const blockers = (proj.blockers || []).filter((b) => !b.is_satisfied && b.status !== "satisfied");
  if (!blockers.length) {
    listEl.innerHTML = `<div style="font-size:12px;color:var(--muted);">No active blockers.</div>`;
  } else {
    listEl.innerHTML = blockers
      .map(
        (b) => `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;padding:4px 8px;border:1px solid var(--border);border-radius:8px;margin-bottom:4px;background:var(--bg);">
        <span style="min-width:0;overflow-wrap:anywhere;">${escapeHtml(b.description)}</span>
        ${b.id ? `<button type="button" class="mini-btn" style="padding:2px 7px;font-size:11px;color:var(--danger);" data-action="remove-project-blocker" data-id="${escapeHtml(b.id)}">×</button>` : ""}
      </div>`
      )
      .join("");
  }
  const pSel = document.getElementById("dp-blocker-project") as HTMLSelectElement | null;
  if (pSel) {
    const otherProjs = (app.stateCache.projects || []).filter(
      (p) => p.id !== proj.id && p.status !== "list" && p.status !== "completed"
    );
    pSel.innerHTML =
      `<option value="">Select project…</option>` +
      otherProjs
        .map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.title)}</option>`)
        .join("");
  }
  const tSel = document.getElementById("dp-blocker-task") as HTMLSelectElement | null;
  if (tSel) {
    const otherTasks = (app.stateCache.allTasks || []).filter(
      (t) => t.project_id !== proj.id && t.status !== "done" && t.effective_status !== "list"
    );
    tSel.innerHTML =
      `<option value="">Select task…</option>` +
      otherTasks
        .map((t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.title)}</option>`)
        .join("");
  }
  syncProjectBlockerInput();
}

export async function submitAddProjectBlocker(): Promise<void> {
  if (!detailState.target || detailState.target.kind !== "project" || !detailState.target.id) return;
  const pid = detailState.target.id;
  const kind = (document.getElementById("dp-blocker-type") as HTMLSelectElement | null)?.value || "project";
  const body: Record<string, unknown> = { dep_type: kind, actor: app.activeUser };
  if (kind === "project") {
    const val = (document.getElementById("dp-blocker-project") as HTMLSelectElement | null)?.value || "";
    if (!val) {
      toast("Select a project first");
      return;
    }
    body.target_project_id = val;
  } else if (kind === "task") {
    const val = (document.getElementById("dp-blocker-task") as HTMLSelectElement | null)?.value || "";
    if (!val) {
      toast("Select a task first");
      return;
    }
    body.target_task_id = val;
  } else if (kind === "date") {
    const val = (document.getElementById("dp-blocker-date") as HTMLInputElement | null)?.value || "";
    if (!val) {
      toast("Pick a date first");
      return;
    }
    body.unlock_at = val;
  }
  try {
    await api(`/api/projects/${encodeURIComponent(pid)}/dependencies`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    toast("Project blocker added");
    await refresh();
    const updated = (app.stateCache.projects || []).find((p) => p.id === pid);
    if (updated) renderProjectBlockers(updated);
  } catch (rawErr) {
    const err = rawErr as Error;
    toast(`Error: ${err.message}`);
  }
}

export async function removeProjectBlocker(depId: string): Promise<void> {
  if (!detailState.target || detailState.target.kind !== "project" || !detailState.target.id) return;
  const pid = detailState.target.id;
  try {
    await api(`/api/dependencies/${encodeURIComponent(depId)}/resolve`, {
      method: "POST",
      body: JSON.stringify({ status: "waived", satisfied_by: app.activeUser }),
    });
    toast("Project blocker removed");
    await refresh();
    const updated = (app.stateCache.projects || []).find((p) => p.id === pid);
    if (updated) renderProjectBlockers(updated);
  } catch (rawErr) {
    const err = rawErr as Error;
    toast(`Error: ${err.message}`);
  }
}

export function openProjectFromTaskDetail(): void {
  const pid = selectEl("d-project").value;
  if (!pid) return;
  if (isDetailDirty()) {
    detailState.pendingConfirmAction = { type: "discard_detail", projectId: pid };
    const confirmTitle = byId("confirm-title");
    confirmTitle.textContent = "Discard changes?";
    confirmTitle.style.color = "var(--text)";
    byId("confirm-message").textContent = "You have unsaved edits. Discard them and jump to the project?";
    byId("confirm-cascade-wrap").style.display = "none";
    const cancelBtn = maybeButtonEl("confirm-cancel-btn");
    if (cancelBtn) cancelBtn.textContent = "Keep Editing";
    const secBtn = maybeButtonEl("confirm-secondary-btn");
    if (secBtn) secBtn.style.display = "none";
    const btn = maybeButtonEl("confirm-primary-btn");
    if (btn) {
      btn.textContent = "Discard & Open";
      btn.style.background = "var(--danger)";
    }
    byId("confirm-modal").classList.add("open");
    return;
  }
  closeDetailModal(true);
  openDetailModal("project", pid);
}

export function closeDetailModal(force = false): void {
  if (!force && isDetailDirty()) {
    detailState.pendingConfirmAction = { type: "discard_detail" };
    const confirmTitle = byId("confirm-title");
    confirmTitle.textContent = "Discard changes?";
    confirmTitle.style.color = "var(--text)";
    byId("confirm-message").textContent = "You have unsaved edits. Discard them and close?";
    byId("confirm-cascade-wrap").style.display = "none";
    const cancelBtn = maybeButtonEl("confirm-cancel-btn");
    if (cancelBtn) cancelBtn.textContent = "Keep Editing";
    const secBtn = maybeButtonEl("confirm-secondary-btn");
    if (secBtn) secBtn.style.display = "none";
    const btn = maybeButtonEl("confirm-primary-btn");
    if (btn) {
      btn.textContent = "Discard";
      btn.style.background = "var(--danger)";
    }
    byId("confirm-modal").classList.add("open");
    return;
  }
  byId("detail-modal").classList.remove("open");
  detailState.target = null;
  initialDraftSig = "";
}

export function openDeleteConfirm(): void {
  const target = detailState.target;
  if (!target) return;
  const title = textareaEl("d-title").value.trim() || "this item";
  const isProject = target.kind === "project";
  detailState.pendingConfirmAction = { type: "delete" };
  const confirmTitle = byId("confirm-title");
  confirmTitle.textContent = isProject ? "Move Project to Trash?" : "Move Task to Trash?";
  confirmTitle.style.color = "var(--danger)";
  const cascadeWrap = byId("confirm-cascade-wrap");
  const cascadeBox = inputEl("confirm-cascade");
  cascadeBox.checked = false;
  if (isProject) {
    const taskCount = (app.stateCache.allTasks || []).filter((t) => t.project_id === target.id).length;
    byId("confirm-message").textContent = taskCount
      ? `Move "${title}" to Trash? Its ${taskCount} task(s) will be kept as standalone tasks unless you check the box below. You can restore it anytime from Preferences → Trash.`
      : `Move the empty project "${title}" to Trash? You can restore it anytime from Preferences → Trash.`;
    if (cascadeWrap.lastChild) {
      cascadeWrap.lastChild.textContent = ` Also move all ${taskCount} task(s) in this project to Trash`;
    }
    cascadeWrap.style.display = taskCount > 0 ? "flex" : "none";
  } else {
    const downstream = (app.stateCache.allTasks || []).filter(
      (t) =>
        (t.status === "todo" || t.status === "in_progress") &&
        (t.blockers || []).some((b) => b.dep_type === "task" && b.target_task_id === target.id)
    );
    if (downstream.length > 0) {
      const names =
        downstream
          .slice(0, 3)
          .map((t) => `"${t.title}"`)
          .join(", ") + (downstream.length > 3 ? ` (+${downstream.length - 3} more)` : "");
      byId("confirm-message").textContent =
        `Move "${title}" to Trash? ${downstream.length} open task(s) depend on it (${names}) and will automatically unblock unless you also move them to Trash.`;
      if (cascadeWrap.lastChild) {
        cascadeWrap.lastChild.textContent = ` Also move those ${downstream.length} dependent task(s) to Trash`;
      }
      cascadeWrap.style.display = "flex";
    } else {
      byId("confirm-message").textContent =
        `Move "${title}" to Trash? You can restore it anytime from Preferences → Trash.`;
      cascadeWrap.style.display = "none";
    }
  }
  const btn = document.querySelector<HTMLButtonElement>("#confirm-modal .danger-solid-btn");
  if (btn) {
    btn.textContent = "Move to Trash";
    btn.style.background = "var(--danger)";
  }
  byId("confirm-modal").classList.add("open");
}

export function openClearBlockerConfirm(depId: string, depType: string, description: string): void {
  detailState.pendingConfirmAction = { type: "clear_blocker", depId };
  const confirmTitle = byId("confirm-title");
  confirmTitle.textContent = "Clear Blocker?";
  confirmTitle.style.color = "var(--danger)";
  byId("confirm-message").textContent =
    `Are you sure you want to manually clear [${depType}] "${description}"?`;
  byId("confirm-cascade-wrap").style.display = "none";
  const btn = document.querySelector<HTMLButtonElement>("#confirm-modal .danger-solid-btn");
  if (btn) {
    btn.textContent = "Yes, Clear";
    btn.style.background = "var(--danger)";
  }
  byId("confirm-modal").classList.add("open");
}

export function openExplodeChecklistConfirm(skipDirtyCheck = false): void {
  if (!detailState.target || detailState.target.mode !== "edit" || detailState.target.kind !== "task" || !detailState.target.id) {
    return;
  }
  if (detailState.target.isQueuedCreate) {
    toast("Save this task online first before turning it into a project");
    return;
  }
  if (app.isOffline) {
    toast("Turning a checklist into a project requires a connection");
    return;
  }
  if (!skipDirtyCheck && isDetailDirty()) {
    openDirtyExternalActionConfirm("explode_checklist");
    return;
  }
  const unchecked = detailState.checklist.filter((i) => !i.done && i.text.trim());
  const skipped = detailState.checklist.filter((i) => i.done).length;
  if (!unchecked.length) {
    toast("Add at least one unchecked item first");
    return;
  }
  const title = textareaEl("d-title").value.trim() || detailState.target.id;
  const ordered = detailState.checklistOrdered;
  const skipNote = skipped ? ` ${skipped} checked item${skipped === 1 ? "" : "s"} will be skipped.` : "";
  const msg = ordered
    ? `Promote "${title}" to a new Project with ${unchecked.length} sequential step${unchecked.length === 1 ? "" : "s"} linked as blockers? Only step 1 starts in Next.${skipNote} The original task moves to Trash.`
    : `Promote "${title}" to a new Project with ${unchecked.length} parallel task${unchecked.length === 1 ? "" : "s"}?${skipNote} The original task moves to Trash.`;
  detailState.pendingConfirmAction = { type: "explode_checklist", id: detailState.target.id, title };
  const confirmTitle = byId("confirm-title");
  confirmTitle.textContent = "Turn into Project?";
  confirmTitle.style.color = "var(--text)";
  byId("confirm-message").textContent = msg;
  byId("confirm-cascade-wrap").style.display = "none";
  const btn = document.querySelector<HTMLButtonElement>("#confirm-modal .danger-solid-btn");
  if (btn) {
    btn.textContent = "Create Project";
    btn.style.background = "var(--accent)";
  }
  byId("confirm-modal").classList.add("open");
}

export function openProjectEmptyPrompt(proj: Project, doneCount: number): void {
  detailState.pendingConfirmAction = {
    type: "project_now_empty",
    projectId: proj.id,
    title: proj.title,
  };
  const confirmTitle = byId("confirm-title");
  confirmTitle.textContent = doneCount > 0 ? "Project complete?" : "Empty project";
  confirmTitle.style.color = "var(--text)";
  byId("confirm-message").textContent =
    doneCount > 0
      ? `"${proj.title}" has no more open tasks (${doneCount} done). Move it to Trash or mark it Completed?`
      : `"${proj.title}" has no tasks left. Move it to Trash or mark it Completed?`;
  byId("confirm-cascade-wrap").style.display = "none";
  const cancelBtn = maybeButtonEl("confirm-cancel-btn");
  if (cancelBtn) cancelBtn.textContent = "Keep Active";
  const secBtn = maybeButtonEl("confirm-secondary-btn");
  if (secBtn) {
    secBtn.textContent = "Mark Completed";
    secBtn.style.display = "inline-flex";
  }
  const btn = maybeButtonEl("confirm-primary-btn");
  if (btn) {
    btn.textContent = "Move to Trash";
    btn.style.background = "var(--danger)";
  }
  byId("confirm-modal").classList.add("open");
}

export function openCleanupEmptyProjectsConfirm(idsCsv: string): void {
  const idSet = new Set(
    String(idsCsv || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
  const targets = (app.stateCache.projects || []).filter(
    (p) => idSet.has(p.id) && p.status === "active" && !p._queued
  );
  if (!targets.length) return;
  if (targets.length === 1) {
    const p = targets[0];
    const doneCount = (app.stateCache.allTasks || []).filter(
      (t) => t.project_id === p.id && t.status === "done"
    ).length;
    openProjectEmptyPrompt(p, doneCount);
    return;
  }
  const shown = targets.slice(0, 4).map((p) => `"${p.title}"`);
  const more = targets.length > 4 ? ` (+${targets.length - 4} more)` : "";
  detailState.pendingConfirmAction = {
    type: "cleanup_empty_projects",
    projectIds: targets.map((p) => p.id),
  };
  const confirmTitle = byId("confirm-title");
  confirmTitle.textContent = "Clean up empty projects?";
  confirmTitle.style.color = "var(--text)";
  byId("confirm-message").textContent =
    `${targets.length} active projects have no open tasks: ${shown.join(", ")}${more}. ` +
    "Move them all to Trash or mark them Completed?";
  byId("confirm-cascade-wrap").style.display = "none";
  const cancelBtn = maybeButtonEl("confirm-cancel-btn");
  if (cancelBtn) cancelBtn.textContent = "Cancel";
  const secBtn = maybeButtonEl("confirm-secondary-btn");
  if (secBtn) {
    secBtn.textContent = "Mark All Completed";
    secBtn.style.display = "inline-flex";
  }
  const btn = maybeButtonEl("confirm-primary-btn");
  if (btn) {
    btn.textContent = "Move All to Trash";
    btn.style.background = "var(--danger)";
  }
  byId("confirm-modal").classList.add("open");
}

async function trashProjectsByIds(ids: string[]): Promise<void> {
  let done = 0;
  let queued = 0;
  const q = new URLSearchParams({ delete_tasks: "false", actor: app.activeUser });
  for (const id of ids) {
    try {
      await api(`/api/projects/${encodeURIComponent(id)}?${q.toString()}`, { method: "DELETE" });
      done += 1;
    } catch (rawErr) {
      const err = rawErr as ApiError;
      if (isConnectivityError(err)) {
        setOffline(true);
        enqueueAction({ kind: "delete_project", projectId: id, deleteTasks: false, actor: app.activeUser });
        queued += 1;
      } else {
        toast(`Error: ${err.message}`);
      }
    }
  }
  if (queued) {
    toast(
      queued === 1
        ? "Saved offline — will move project to Trash when reconnected"
        : `Saved offline — will move ${queued} projects to Trash when reconnected`
    );
    render();
  } else if (done) {
    toast(done === 1 ? "Project moved to Trash" : `${done} projects moved to Trash`);
    refresh();
  }
}

async function completeProjectsByIds(ids: string[]): Promise<void> {
  let done = 0;
  let queued = 0;
  for (const id of ids) {
    const payload = { status: "completed", actor: app.activeUser };
    try {
      await api(`/api/projects/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      done += 1;
    } catch (rawErr) {
      const err = rawErr as ApiError;
      if (isConnectivityError(err)) {
        setOffline(true);
        enqueueAction({ kind: "update_project", projectId: id, payload });
        queued += 1;
      } else {
        toast(`Error: ${err.message}`);
      }
    }
  }
  if (queued) {
    toast(
      queued === 1
        ? "Saved offline — will complete project when reconnected"
        : `Saved offline — will complete ${queued} projects when reconnected`
    );
    render();
  } else if (done) {
    toast(done === 1 ? "Project marked Completed" : `${done} projects marked Completed`);
    refresh();
  }
}

export function closeDeleteConfirm(cancelled = true): void {
  const action = detailState.pendingConfirmAction;
  if (cancelled && action && action.type === "complete_project" && action.selectEl && action.prevStatus) {
    action.selectEl.value = action.prevStatus;
  }
  const cancelBtn = maybeButtonEl("confirm-cancel-btn");
  if (cancelBtn) cancelBtn.textContent = "Cancel";
  const secBtn = maybeButtonEl("confirm-secondary-btn");
  if (secBtn) {
    secBtn.textContent = "Discard & Continue";
    secBtn.style.display = "none";
  }
  byId("confirm-modal").classList.remove("open");
  detailState.pendingConfirmAction = null;
}

export function confirmSecondary(): void {
  const action = detailState.pendingConfirmAction;
  closeDeleteConfirm(false);
  if (!action) return;
  if (action.type === "project_now_empty" && action.projectId) {
    void updateProjectField(action.projectId, { status: "completed" });
    return;
  }
  if (action.type === "cleanup_empty_projects" && action.projectIds && action.projectIds.length) {
    void completeProjectsByIds(action.projectIds);
    return;
  }
  if (action.type !== "dirty_external_action") return;
  if (action.externalAction === "ask_agent") {
    launchAskOpenClawForEmailBlocker();
  } else if (action.externalAction === "explode_checklist") {
    openExplodeChecklistConfirm(true);
  }
}

export async function confirmDelete(): Promise<void> {
  const action = detailState.pendingConfirmAction;
  const checked = inputEl("confirm-cascade").checked;
  closeDeleteConfirm(false);
  if (!action) return;
  if (action.type === "discard_detail") {
    closeDetailModal(true);
    if (action.projectId) openDetailModal("project", action.projectId);
    return;
  }
  if (action.type === "dirty_external_action") {
    const ok = await submitDetailForm(undefined, true);
    if (!ok) return;
    if (action.externalAction === "ask_agent") {
      launchAskOpenClawForEmailBlocker();
    } else if (action.externalAction === "explode_checklist") {
      openExplodeChecklistConfirm(true);
    }
    return;
  }
  if (action.type === "complete_project" && action.projectId) {
    await updateProjectField(action.projectId, {
      status: "completed",
      complete_open_tasks: checked,
    });
    return;
  }
  if (action.type === "project_now_empty" && action.projectId) {
    await trashProjectsByIds([action.projectId]);
    return;
  }
  if (action.type === "cleanup_empty_projects" && action.projectIds && action.projectIds.length) {
    await trashProjectsByIds(action.projectIds);
    return;
  }
  if (action.type === "complete_project_detail" && action.projectId && action.payload) {
    await saveProjectPatch(action.projectId, {
      ...action.payload,
      complete_open_tasks: checked,
    });
    return;
  }
  if (action.type === "explode_checklist" && action.id) {
    const taskId = action.id;
    try {
      await flushPendingChecklistOps();
      const res = await api<{ project?: Project; tasks?: Task[]; ordered?: boolean }>(
        `/api/tasks/${encodeURIComponent(taskId)}/explode-checklist`,
        {
          method: "POST",
          body: JSON.stringify({ actor: app.activeUser }),
        }
      );
      const count = (res.tasks || []).length;
      const projTitle = res.project?.title || action.title || "New Project";
      toast(`Created project "${projTitle}" (${count} ${res.ordered ? "linked steps" : "tasks"})`);
      closeDetailModal(true);
      await refresh();
      if (res.project?.id) {
        openProjectTasks(res.project.id);
      }
    } catch (rawErr) {
      const err = rawErr as ApiError;
      if (isConnectivityError(err)) {
        setOffline(true);
        toast("Turning a checklist into a project requires a connection");
      } else {
        toast(`Error: ${err.message}`);
      }
    }
    return;
  }
  if (action.type === "clear_blocker" && action.depId) {
    await clearBlocker(action.depId);
    detailState.blockers = detailState.blockers.filter((b) => b.id !== action.depId);
    renderDetailBlockersRows();
    return;
  }
  if (!detailState.target || !detailState.target.id) return;
  const { kind, id, isQueuedCreate } = detailState.target;
  const deleteTasks = checked;

  if (isQueuedCreate) {
    app.outbox = app.outbox.filter((o) => o.id !== id);
    saveOutbox();
    toast(kind === "project" ? "Removed queued project" : "Removed queued task");
    closeDetailModal(true);
    render();
    return;
  }

  if (kind === "project") {
    const q = new URLSearchParams({
      delete_tasks: deleteTasks ? "true" : "false",
      actor: app.activeUser,
    });
    try {
      await api(`/api/projects/${encodeURIComponent(id)}?${q.toString()}`, { method: "DELETE" });
      toast("Project moved to Trash");
      closeDetailModal(true);
      refresh();
    } catch (rawErr) {
      const err = rawErr as ApiError;
      if (isConnectivityError(err)) {
        setOffline(true);
        enqueueAction({ kind: "delete_project", projectId: id, deleteTasks, actor: app.activeUser });
        toast("Saved offline — will delete project when reconnected");
        closeDetailModal(true);
        render();
      } else {
        toast(`Error: ${err.message}`);
      }
    }
  } else {
    const q = new URLSearchParams({
      delete_downstream: deleteTasks ? "true" : "false",
      actor: app.activeUser,
    });
    try {
      const res = await api<{ downstream_deleted_ids?: string[] }>(
        `/api/tasks/${encodeURIComponent(id)}?${q.toString()}`,
        {
          method: "DELETE",
        }
      );
      const extra =
        res && Array.isArray(res.downstream_deleted_ids) && res.downstream_deleted_ids.length
          ? ` (+${res.downstream_deleted_ids.length} dependent)`
          : "";
      toast(`Task moved to Trash${extra}`);
      closeDetailModal(true);
      refresh();
    } catch (rawErr) {
      const err = rawErr as ApiError;
      if (isConnectivityError(err)) {
        setOffline(true);
        enqueueAction({ kind: "delete_task", taskId: id, deleteDownstream: deleteTasks, actor: app.activeUser });
        toast("Saved offline — will delete task when reconnected");
        closeDetailModal(true);
        render();
      } else {
        toast(`Error: ${err.message}`);
      }
    }
  }
}

export async function saveProjectPatch(id: string, payload: Record<string, unknown>): Promise<void> {
  const reqPayload: Record<string, unknown> =
    detailState.target && detailState.target.loadedUpdatedAt && !("expected_updated_at" in payload)
      ? { ...payload, expected_updated_at: detailState.target.loadedUpdatedAt }
      : payload;
  try {
    await api(`/api/projects/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(reqPayload),
    });
    toast("Project saved");
    closeDetailModal(true);
    refresh();
  } catch (rawErr) {
    const err = rawErr as ApiError;
    if (err && err.status === 409) {
      const overwrite = confirm(
        "This project was updated elsewhere since you opened it.\n\nPress OK to overwrite with your changes, or Cancel to reload the latest version."
      );
      if (overwrite) {
        const { expected_updated_at: _ignored, ...forcePayload } = reqPayload;
        try {
          await api(`/api/projects/${encodeURIComponent(id)}`, {
            method: "PATCH",
            body: JSON.stringify(forcePayload),
          });
          toast("Project saved (overwrote newer changes)");
          closeDetailModal(true);
          refresh();
        } catch (rawRetryErr) {
          const retryErr = rawRetryErr as ApiError;
          if (isConnectivityError(retryErr)) {
            setOffline(true);
            enqueueAction({ kind: "update_project", projectId: id, payload: forcePayload });
            toast("Saved offline — will sync when reconnected");
            closeDetailModal(true);
            render();
          } else {
            toast(`Error: ${retryErr?.message || "Failed to save project"}`);
          }
        }
      } else {
        await refresh();
        openDetailModal("project", id);
        toast("Reloaded latest project");
      }
      return;
    }
    if (isConnectivityError(err)) {
      setOffline(true);
      const { expected_updated_at: _ignored, ...offlinePayload } = reqPayload;
      enqueueAction({ kind: "update_project", projectId: id, payload: offlinePayload });
      toast("Saved offline — will sync when reconnected");
      closeDetailModal(true);
      render();
    } else {
      toast(`Error: ${err.message}`);
    }
  }
}

let isSubmittingDetail = false;

export async function submitDetailForm(e?: Event, keepOpenOnSuccess = false): Promise<boolean> {
  if (e) e.preventDefault();
  if (isSubmittingDetail || !detailState.target) return false;
  const { mode, kind, id } = detailState.target;
  const title = textareaEl("d-title").value.trim();
  if (!title) {
    toast("Title is required");
    textareaEl("d-title").focus();
    return false;
  }
  const description = "";
  const notes = textareaEl("d-notes").value;
  const saveBtn = maybeButtonEl("d-save-btn");

  isSubmittingDetail = true;
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = "Saving…";
  }

  try {
    if (kind === "project") {
      const scope = selectEl("dp-scope").value;
      const priority = selectEl("dp-priority").value;
      const dpPlaceEl = document.getElementById("dp-place") as HTMLSelectElement | null;
      const dpDueEl = maybeInputEl("dp-due");
      const dpDeferEl = maybeInputEl("dp-defer");
      const dpTagsEl = maybeInputEl("dp-tags");
      const projDueAt = dpDueEl ? dpDueEl.value.trim() || null : undefined;
      const projDeferUntil = dpDeferEl ? dpDeferEl.value.trim() || null : undefined;
      const projRecurrence = maybeById("dp-repeat-freq") ? readRepeatFromForm("dp") : undefined;
      const projTags = dpTagsEl
        ? Array.from(
            new Set(
              dpTagsEl.value
                .split(/[\s,]+/)
                .map((s) => s.trim().replace(/^#+/, "").toLowerCase())
                .filter(Boolean)
            )
          )
        : undefined;
      if (mode === "create") {
        const status = selectEl("d-kind").value === "list" ? "list" : "active";
        const payload = buildProjectCreatePayload({
          title,
          description,
          scope,
          priority,
          status,
          place: dpPlaceEl ? dpPlaceEl.value || null : undefined,
          dueAt: projDueAt ?? undefined,
          deferUntil: projDeferUntil ?? undefined,
          recurrence: projRecurrence ?? undefined,
          tags: projTags,
          notes,
          actor: app.activeUser,
        });
        if (app.isOffline) {
          enqueueAction({ kind: "create_project", payload });
          toast("Project queued offline — will sync when reconnected");
          closeDetailModal(true);
          render();
          return true;
        }
        try {
          await api("/api/projects", { method: "POST", body: JSON.stringify(payload) });
          toast(status === "list" ? "List added" : "Project added");
          closeDetailModal(true);
          refresh();
        } catch (rawErr) {
          const err = rawErr as ApiError;
          if (isConnectivityError(err)) {
            setOffline(true);
            enqueueAction({ kind: "create_project", payload });
            toast("Project queued offline — will sync when reconnected");
            closeDetailModal(true);
            render();
          } else {
            toast(`Error: ${err.message}`);
            return false;
          }
        }
        return true;
      }
      if (!id) return false;
      if (detailState.target.isQueuedCreate) {
        const entry = app.outbox.find((o) => o.id === id && o.kind === "create_project");
        if (entry) {
          entry.payload = { ...entry.payload, title, description, scope, priority, metadata: { notes } };
          saveOutbox();
        }
        toast("Updated queued project");
        closeDetailModal(true);
        render();
        return true;
      }
      const status = selectEl("dp-type").value === "list" ? "list" : selectEl("dp-status").value || "active";
      const payload = buildProjectUpdatePayload({
        title,
        description,
        scope,
        priority,
        status,
        hasPlaceField: !!dpPlaceEl,
        place: dpPlaceEl ? dpPlaceEl.value || null : null,
        dueAt: projDueAt,
        deferUntil: projDeferUntil,
        recurrence: projRecurrence,
        tags: projTags,
        notes,
        actor: app.activeUser,
      });
      const prevProj = (app.stateCache.projects || []).find((p) => p.id === id);
      if (status === "completed" && (!prevProj || prevProj.status !== "completed")) {
        const openCount = (app.stateCache.allTasks || []).filter(
          (t) =>
            t.project_id === id &&
            (t.status === "todo" || t.status === "in_progress" || t.status === "on_hold")
        ).length;
        if (openCount > 0) {
          detailState.pendingConfirmAction = { type: "complete_project_detail", projectId: id, payload };
          const confirmTitle = byId("confirm-title");
          confirmTitle.textContent = "Complete Project?";
          confirmTitle.style.color = "var(--text)";
          byId("confirm-message").textContent = `"${title || id}" still has ${openCount} open task(s).`;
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
          return false;
        }
      }
      if (app.isOffline) {
        enqueueAction({ kind: "update_project", projectId: id, payload });
        toast("Saved offline — will sync when reconnected");
        closeDetailModal(true);
        render();
        return true;
      }
      await saveProjectPatch(id, payload);
      return true;
    }

    // Task (create or edit)
    commitPendingTagInput();
    const dueVal = inputEl("d-due").value || null;
    const deferVal = inputEl("d-defer").value || null;
    const rawRemindInput = inputEl("d-remind").value.trim();
    const remVal = localInputValueToIso(rawRemindInput);
    if (rawRemindInput && rawRemindInput !== detailInitialRemindValue) {
      const hasSub = await hasLocalPushSubscription();
      if (!hasSub) {
        const proceed = confirm(
          "Push alerts aren't enabled on this device, so you may not receive this reminder here.\n\nSave anyway?"
        );
        if (!proceed) return false;
      }
    }
    const projVal = selectEl("d-project").value || null;
    const recVal = readRepeatFromForm("d");
    const draftBlocker = buildPendingBlockerPayload();
    const stagedBlockers = detailState.pendingBlockers.map((p) => p.payload);
    if (draftBlocker) stagedBlockers.push(draftBlocker);

    const dPlaceEl = document.getElementById("d-place") as HTMLSelectElement | null;
    const dStatusEl = document.getElementById("d-status") as HTMLSelectElement | null;
    const chosenStatus = dStatusEl ? dStatusEl.value : "todo";
    if (mode === "create") {
      const clientRequestId = `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      const payload = buildTaskCreatePayload({
        title,
        description,
        projectId: projVal,
        scope: selectEl("d-scope").value,
        priority: selectEl("d-priority").value,
        status: chosenStatus === "on_hold" ? "on_hold" : null,
        includePlace: !!dPlaceEl,
        place: dPlaceEl ? dPlaceEl.value || "inherit" : null,
        dueAt: dueVal,
        deferUntil: deferVal,
        recurrence: recVal,
        remindAt: remVal,
        tags: detailState.tags.slice(),
        clientRequestId,
        notes,
        checklist: detailState.checklist,
        checklistOrdered: detailState.checklistOrdered,
        actor: app.activeUser,
      });
      if (app.isOffline) {
        enqueueAction({
          kind: "create_task",
          payload,
          pendingBlockers: stagedBlockers.map((bp) => ({ payload: bp, label: blockerPreviewLabel(bp) })),
        });
        toast("Task queued offline — will sync when reconnected");
        closeDetailModal(true);
        render();
        return true;
      }
      try {
        if (stagedBlockers.length) {
          await api("/api/tasks/graph", {
            method: "POST",
            body: JSON.stringify(
              buildTaskGraphCreatePayload(
                {
                  title,
                  description,
                  projectId: projVal,
                  scope: selectEl("d-scope").value,
                  priority: selectEl("d-priority").value,
                  status: chosenStatus === "on_hold" ? "on_hold" : null,
                  includePlace: !!dPlaceEl,
                  place: dPlaceEl ? dPlaceEl.value || "inherit" : null,
                  dueAt: dueVal,
                  deferUntil: deferVal,
                  recurrence: recVal,
                  remindAt: remVal,
                  tags: detailState.tags.slice(),
                  clientRequestId,
                  notes,
                  checklist: detailState.checklist,
                  checklistOrdered: detailState.checklistOrdered,
                  actor: app.activeUser,
                },
                stagedBlockers as unknown as Record<string, unknown>[]
              )
            ),
          });
        } else {
          await api("/api/tasks", {
            method: "POST",
            body: JSON.stringify(payload),
          });
        }
        toast(stagedBlockers.length ? "Task & blocker(s) added" : "Task added");
        closeDetailModal(true);
        refresh();
        return true;
      } catch (rawErr) {
        const err = rawErr as ApiError;
        if (isConnectivityError(err)) {
          setOffline(true);
          enqueueAction({
            kind: "create_task",
            payload,
            pendingBlockers: stagedBlockers.map((bp) => ({ payload: bp, label: blockerPreviewLabel(bp) })),
          });
          toast("Task queued offline — will sync when reconnected");
          closeDetailModal(true);
          render();
          return true;
        } else {
          toast(`Error: ${err.message}`);
          return false;
        }
      }
    }

    if (!id) return false;
    if (detailState.target.isQueuedCreate) {
      const entry = app.outbox.find((o) => o.id === id && o.kind === "create_task");
      if (entry) {
        entry.payload = {
          ...entry.payload,
          title,
          description,
          project_id: projVal,
          scope: selectEl("d-scope").value,
          priority: selectEl("d-priority").value,
          ...(chosenStatus === "on_hold" ? { status: "on_hold" } : { status: "todo" }),
          due_at: dueVal,
          defer_until: deferVal,
          recurrence: recVal,
          remind_at: remVal,
          tags: detailState.tags.slice(),
          metadata: {
            ...((entry.payload?.metadata as Record<string, unknown>) || {}),
            notes,
            checklist: detailState.checklist,
            checklist_ordered: detailState.checklistOrdered,
          },
        };
        entry.pendingBlockers = stagedBlockers.map((bp, i) =>
          detailState.pendingBlockers[i]
            ? detailState.pendingBlockers[i]
            : { payload: bp, label: blockerPreviewLabel(bp) }
        );
        saveOutbox();
      }
      toast("Updated queued task");
      closeDetailModal(true);
      render();
      return true;
    }

    const prevTask = (app.stateCache.allTasks || []).find((t) => t.id === id) || null;
    const nextStatus =
      chosenStatus === "on_hold"
        ? "on_hold"
        : prevTask && prevTask.status === "on_hold"
          ? "todo"
          : null;
    const payload = buildTaskUpdatePayload({
      title,
      description,
      projectId: projVal,
      scope: selectEl("d-scope").value,
      priority: selectEl("d-priority").value,
      status: nextStatus,
      hasPlaceField: !!dPlaceEl,
      place: dPlaceEl ? dPlaceEl.value || "inherit" : null,
      dueAt: dueVal,
      deferUntil: deferVal,
      recurrence: recVal,
      remindAt: remVal,
      tags: detailState.tags.slice(),
      notes,
      actor: app.activeUser,
    });
    const doneChanged = detailPendingDoneState !== detailInitialDoneState;
    const desiredDone = detailPendingDoneState;
    // Ensure any in-flight checklist edits finish first so loadedUpdatedAt matches the server
    await flushPendingChecklistOps();
    if (app.isOffline) {
      enqueueAction({ kind: "update_task", taskId: id, payload });
      if (draftBlocker) {
        enqueueAction({
          kind: "add_dependency",
          taskId: id,
          payload: draftBlocker as unknown as Record<string, unknown>,
        });
      }
      if (doneChanged) {
        enqueueAction({
          kind: desiredDone ? "complete_task" : "reopen_task",
          taskId: id,
          payload: { actor: app.activeUser },
        });
      }
      toast("Saved offline — will sync when reconnected");
      closeDetailModal(true);
      render();
      return true;
    }
    const onlinePayload = detailState.target.loadedUpdatedAt
      ? { ...payload, expected_updated_at: detailState.target.loadedUpdatedAt }
      : payload;
    try {
      const updatedTask = await api<Task>(`/api/tasks/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(onlinePayload),
      });
      if (updatedTask && updatedTask.updated_at) {
        syncLocalTaskUpdatedAt(id, updatedTask.updated_at);
      }
      if (draftBlocker) {
        await api(`/api/tasks/${encodeURIComponent(id)}/dependencies`, {
          method: "POST",
          body: JSON.stringify(draftBlocker),
        });
      }
      if (keepOpenOnSuccess) {
        detailInitialDoneState = desiredDone;
        initialDraftSig = computeDetailDraftSig();
      } else {
        closeDetailModal(true);
      }
      if (doneChanged) {
        if (desiredDone) {
          await completeTask(id);
        } else {
          await reopenTask(id);
        }
      } else {
        toast(draftBlocker ? "Task & blocker saved" : "Task saved");
        refresh();
      }
      return true;
    } catch (rawErr) {
      const err = rawErr as ApiError;
      if (err && err.status === 409) {
        const overwrite = confirm(
          "This task was updated elsewhere since you opened it.\n\nPress OK to overwrite with your changes, or Cancel to reload the latest version."
        );
        if (overwrite) {
          try {
            await api(`/api/tasks/${encodeURIComponent(id)}`, {
              method: "PATCH",
              body: JSON.stringify(payload),
            });
            if (draftBlocker) {
              await api(`/api/tasks/${encodeURIComponent(id)}/dependencies`, {
                method: "POST",
                body: JSON.stringify(draftBlocker),
              });
            }
            toast("Task saved (overwrote newer changes)");
            closeDetailModal(true);
            refresh();
          } catch (rawRetryErr) {
            const retryErr = rawRetryErr as ApiError;
            if (isConnectivityError(retryErr)) {
              setOffline(true);
              enqueueAction({ kind: "update_task", taskId: id, payload });
              if (draftBlocker) {
                enqueueAction({
                  kind: "add_dependency",
                  taskId: id,
                  payload: draftBlocker as unknown as Record<string, unknown>,
                });
              }
              toast("Saved offline — will sync when reconnected");
              closeDetailModal(true);
            } else {
              toast(`Error: ${retryErr?.message || "Failed to save task"}`);
            }
          }
        } else {
          await refresh();
          openDetailModal("task", id);
          toast("Reloaded latest task");
        }
      } else if (isConnectivityError(err)) {
        setOffline(true);
        enqueueAction({ kind: "update_task", taskId: id, payload });
        if (draftBlocker) {
          enqueueAction({
            kind: "add_dependency",
            taskId: id,
            payload: draftBlocker as unknown as Record<string, unknown>,
          });
        }
        toast("Saved offline — will sync when reconnected");
        closeDetailModal(true);
        render();
      } else {
        toast(`Error: ${err.message}`);
      }
    }
  } finally {
    isSubmittingDetail = false;
    if (saveBtn) {
      saveBtn.disabled = false;
      syncDetailSaveButtonLabel();
    }
  }
  return true;
}

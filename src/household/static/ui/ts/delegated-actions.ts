/** Delegated event listeners for dynamically rendered TS templates (replaces inline JS-in-HTML strings). */

import {
  applyQuickAddTagSuggestion,
  completeTask,
  deleteTagFromUI,
  filterByTagFromManager,
  loadActivitySheet,
  loadNotificationsSheet,
  openHelpSheet,
  openTagsSheet,
  purgeFromTrash,
  renameTagFromUI,
  reopenTask,
  restoreFromTrash,
  setActiveUser,
  setHelpTab,
  setManualPresence,
  trackWarningAsTask,
} from "./actions";
import { openExportModal } from "./export-modal";
import { openCleanupEmptyProjectsConfirm,
  openClearBlockerConfirm,
  openDetailModal,
  removeProjectBlocker,
} from "./detail-modal";
import {
  addDetailTag,
  commitChecklistEdit,
  editEmailBlockerQuery,
  handleChecklistEditKey,
  moveChecklistItem,
  quickCreateBlockerTask,
  removeChecklistItem,
  removeDetailTag,
  removePendingBlocker,
  selectBlockerTask,
  startEditChecklistItem,
  testEmailBlockerQuery,
  toggleChecklistItem,
  toggleEmailBlockerRearm,
} from "./detail-tabs";
import { maybeInputEl } from "./dom";
import { openDownstreamFromCard, openTagView, quickWaiveBlocker, toggleTagFilter } from "./format";
import {
  copyGmailAuthCmd,
  exitSubView,
  openProjectTasks,
  removeProjectFilter,
  removeScopeFilter,
  removeTagFilter,
  setScopeFilter,
  toggleFilterShowLater,
  toggleGmailAuthDetails,
  toggleShowCompletedProjects,
  openBrowseView,
  setNextGroupMode,
  setNextGroupsCollapsed,
  toggleNextGroupCollapse,
} from "./render";
import { runToastAction } from "./state";

let installed = false;

function numAttr(el: HTMLElement, key: string): number {
  return Number.parseInt(el.dataset[key] || "", 10);
}

function handleActionClick(el: HTMLElement, e: MouseEvent): void {
  const action = el.dataset.action;
  if (!action) return;
  if (el.hasAttribute("data-prevent")) e.preventDefault();
  if (el.hasAttribute("data-stop")) e.stopPropagation();

  switch (action) {
    case "set-active-user":
      setActiveUser(el.dataset.member || "");
      return;
    case "run-toast-action":
      runToastAction();
      return;
    case "set-help-tab":
      setHelpTab((el.dataset.slug || "walkthroughs") as "walkthroughs" | "user-guide" | "power-user" | "agent");
      return;
    case "open-help-sheet":
      openHelpSheet((el.dataset.slug || "walkthroughs") as "walkthroughs" | "user-guide" | "power-user" | "agent");
      return;
    case "open-detail":
      openDetailModal(
        (el.dataset.kind || "task") as "task" | "project",
        el.dataset.id || ""
      );
      return;
    case "open-project-tasks":
      openProjectTasks(el.dataset.id || "");
      return;
    case "open-export":
      openExportModal(el.dataset.id || "");
      return;
    case "open-downstream":
      openDownstreamFromCard(el.dataset.id || "");
      return;
    case "quick-waive-blocker":
      quickWaiveBlocker(el.dataset.id || "");
      return;
    case "open-tag-view":
      openTagView(el.dataset.tag || "");
      return;
    case "toggle-tag-filter":
      toggleTagFilter(el.dataset.tag || "");
      return;
    case "remove-tag-filter":
      removeTagFilter(el.dataset.tag || "");
      return;
    case "remove-project-filter":
      removeProjectFilter();
      return;
    case "set-scope-filter":
      setScopeFilter(el.dataset.scope || null);
      return;
    case "remove-scope-filter":
      removeScopeFilter();
      return;
    case "toggle-filter-show-later":
      toggleFilterShowLater();
      return;
    case "toggle-show-completed-projects":
      toggleShowCompletedProjects();
      return;
    case "set-next-group":
      setNextGroupMode(el.dataset.mode || "list");
      return;
    case "toggle-next-group-collapse":
      toggleNextGroupCollapse(el.dataset.key || "");
      return;
    case "set-next-groups-collapsed":
      setNextGroupsCollapsed(el.dataset.collapsed === "true");
      return;
    case "open-browse-view":
      openBrowseView(el.dataset.view || "");
      return;
    case "exit-subview":
      exitSubView();
      return;
    case "open-cleanup-empty-projects":
      openCleanupEmptyProjectsConfirm(el.dataset.ids || "");
      return;
    case "complete-task":
      completeTask(el.dataset.id || "", el);
      return;
    case "reopen-task":
      reopenTask(el.dataset.id || "", el);
      return;
    case "set-manual-presence":
      setManualPresence(el.dataset.slug || "", el.dataset.present === "true");
      return;
    case "load-notifications":
      loadNotificationsSheet(el.dataset.more === "true");
      return;
    case "load-activity":
      loadActivitySheet(el.dataset.more === "true");
      return;
    case "restore-from-trash":
      restoreFromTrash(
        (el.dataset.kind || "task") as "task" | "project",
        el.dataset.id || ""
      );
      return;
    case "purge-from-trash":
      purgeFromTrash(
        (el.dataset.kind || "task") as "task" | "project",
        el.dataset.id || ""
      );
      return;
    case "open-tags-sheet":
      openTagsSheet();
      return;
    case "filter-by-tag-manager":
      filterByTagFromManager(el.dataset.tag || "", el.dataset.doneOnly === "true");
      return;
    case "rename-tag":
      renameTagFromUI(el.dataset.tag || "");
      return;
    case "delete-tag":
      deleteTagFromUI(el.dataset.tag || "", numAttr(el, "total"));
      return;
    case "apply-quick-add-tag":
      applyQuickAddTagSuggestion(el.dataset.tag || "");
      return;
    case "remove-detail-tag":
      removeDetailTag(el.dataset.tag || "");
      return;
    case "toggle-checklist-item":
      toggleChecklistItem(numAttr(el, "idx"));
      return;
    case "start-edit-checklist-item":
      startEditChecklistItem(numAttr(el, "idx"));
      return;
    case "move-checklist-item":
      moveChecklistItem(numAttr(el, "idx"), numAttr(el, "delta"));
      return;
    case "remove-checklist-item":
      removeChecklistItem(numAttr(el, "idx"));
      return;
    case "toggle-email-blocker-rearm":
      toggleEmailBlockerRearm(el.dataset.id || "");
      return;
    case "edit-email-blocker-query":
      editEmailBlockerQuery(el.dataset.id || "");
      return;
    case "test-email-blocker-query":
      testEmailBlockerQuery(el.dataset.query || "");
      return;
    case "open-clear-blocker-confirm":
      openClearBlockerConfirm(
        el.dataset.id || "",
        el.dataset.depType || "",
        el.dataset.desc || ""
      );
      return;
    case "remove-project-blocker":
      removeProjectBlocker(el.dataset.id || "");
      return;
    case "remove-pending-blocker":
      removePendingBlocker(numAttr(el, "idx"));
      return;
    case "quick-create-blocker-task":
      quickCreateBlockerTask();
      return;
    case "select-blocker-task":
      selectBlockerTask(el.dataset.id || "", el.dataset.title || "");
      return;
    case "toggle-gmail-auth-details":
      toggleGmailAuthDetails();
      return;
    case "copy-gmail-auth-cmd":
      void copyGmailAuthCmd(el.dataset.cmd || "");
      return;
    case "track-system-warning":
      void trackWarningAsTask(el.dataset.key || "");
      return;
    case "open-warning-task":
      if (el.dataset.id) {
        openDetailModal("task", el.dataset.id);
      } else {
        toggleGmailAuthDetails();
      }
      return;
    default:
      return;
  }
}

export function initDelegatedActions(): void {
  if (installed) return;
  installed = true;

  document.addEventListener("click", (e: MouseEvent) => {
    const target = e.target as Element | null;
    const el = target?.closest<HTMLElement>("[data-action]");
    if (!el) return;
    handleActionClick(el, e);
  });

  document.addEventListener("change", (e: Event) => {
    const target = e.target as Element | null;
    const el = target?.closest<HTMLElement>("[data-change-action]");
    if (!el) return;
    if (el.dataset.changeAction === "toggle-checklist-item") {
      toggleChecklistItem(numAttr(el, "idx"));
    }
  });

  document.addEventListener("mousedown", (e: MouseEvent) => {
    const target = e.target as Element | null;
    const el = target?.closest<HTMLElement>("[data-mousedown-action]");
    if (!el) return;
    const act = el.dataset.mousedownAction;
    if (act === "prevent") {
      e.preventDefault();
    } else if (act === "add-detail-tag") {
      e.preventDefault();
      addDetailTag(el.dataset.tag || "");
      const inp = maybeInputEl("d-tag-input");
      if (inp) {
        inp.value = "";
        inp.focus();
      }
    }
  });

  document.addEventListener("keydown", (e: KeyboardEvent) => {
    const target = e.target as Element | null;
    const el = target?.closest<HTMLElement>("[data-keydown-action]");
    if (!el) return;
    const act = el.dataset.keydownAction;
    if (act === "open-detail" && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      if (el.hasAttribute("data-stop")) e.stopPropagation();
      openDetailModal(
        (el.dataset.kind || "task") as "task" | "project",
        el.dataset.id || ""
      );
    } else if (act === "checklist-edit-key") {
      handleChecklistEditKey(e, numAttr(el, "idx"));
    }
  });

  document.addEventListener("focusout", (e: FocusEvent) => {
    const target = e.target as Element | null;
    const el = target?.closest<HTMLElement>("[data-blur-action]");
    if (!el) return;
    if (el.dataset.blurAction === "commit-checklist-edit") {
      commitChecklistEdit(numAttr(el, "idx"));
    }
  });
}

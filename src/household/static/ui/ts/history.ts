/**
 * Browser History API helper for in-session Back/Forward navigation.
 *
 * Tracks main view state (active tab + filter/project view) in `history.state`
 * without modifying the URL. Also coordinates overlay sentinel entries so
 * Android Back continues to dismiss open modals/sheets cleanly without leaving
 * dead history entries when navigating directly from an overlay to a new view.
 */

import type { ActiveTab, FilterState } from "./types";

export interface NavSnapshot {
  hhNav: true;
  tab: ActiveTab;
  filter: FilterState;
}

export interface OverlaySentinel {
  hhOverlay: true;
}

interface HistoryLike {
  readonly state: unknown;
  pushState: (data: unknown, unused: string, url?: string | URL | null) => void;
  replaceState: (data: unknown, unused: string, url?: string | URL | null) => void;
}

const VALID_TABS: ReadonlySet<string> = new Set(["next", "projects", "lists"]);

export function cloneFilterState(filter: FilterState): FilterState {
  return {
    open: Boolean(filter.open),
    projectId: filter.projectId || null,
    tags: Array.isArray(filter.tags) ? [...filter.tags] : [],
    query: typeof filter.query === "string" ? filter.query : "",
    includeDone: Boolean(filter.includeDone),
    blockedOnly: Boolean(filter.blockedOnly),
    upcoming: Boolean(filter.upcoming),
    showLater: Boolean(filter.showLater),
  };
}

export function createNavSnapshot(tab: ActiveTab, filter: FilterState): NavSnapshot {
  return {
    hhNav: true,
    tab,
    filter: cloneFilterState(filter),
  };
}

export function isNavSnapshot(value: unknown): value is NavSnapshot {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (v.hhNav !== true) return false;
  if (typeof v.tab !== "string" || !VALID_TABS.has(v.tab)) return false;
  if (!v.filter || typeof v.filter !== "object") return false;
  return true;
}

export function navSnapshotsEqual(a: NavSnapshot, b: NavSnapshot): boolean {
  if (a.tab !== b.tab) return false;
  const fa = a.filter;
  const fb = b.filter;
  if (
    fa.open !== fb.open ||
    fa.projectId !== fb.projectId ||
    fa.query !== fb.query ||
    fa.includeDone !== fb.includeDone ||
    fa.blockedOnly !== fb.blockedOnly ||
    fa.upcoming !== fb.upcoming ||
    fa.showLater !== fb.showLater ||
    fa.tags.length !== fb.tags.length
  ) {
    return false;
  }
  for (let i = 0; i < fa.tags.length; i++) {
    if (fa.tags[i] !== fb.tags[i]) return false;
  }
  return true;
}

export interface NavControllerOptions {
  history: HistoryLike;
  getSnapshot: () => NavSnapshot;
  applySnapshot: (snap: NavSnapshot) => void;
  getTopOpenOverlay: () => { id: string; close: () => void } | null;
}

export interface NavController {
  init: () => void;
  push: () => void;
  replace: () => void;
  ensureOverlaySentinel: () => void;
  handlePopState: (state: unknown) => void;
}

export function createNavController(options: NavControllerOptions): NavController {
  const { history, getSnapshot, applySnapshot, getTopOpenOverlay } = options;
  let hasOverlaySentinel = false;
  let isApplyingHistory = false;
  let initialized = false;

  const ensureOverlaySentinel = (): void => {
    if (!initialized || isApplyingHistory) return;
    if (!hasOverlaySentinel && getTopOpenOverlay()) {
      const sentinel: OverlaySentinel = { hhOverlay: true };
      history.pushState(sentinel, "");
      hasOverlaySentinel = true;
    }
  };

  const init = (): void => {
    initialized = true;
    const snap = getSnapshot();
    history.replaceState(snap, "");
  };

  const push = (): void => {
    if (!initialized || isApplyingHistory) return;
    const next = getSnapshot();
    // If an overlay sentinel was left behind after the overlay closed manually
    // (e.g., X button, Escape, or "View Tasks" from a project modal), overwrite
    // it instead of stacking a new entry on top of a dead sentinel.
    if (hasOverlaySentinel && !getTopOpenOverlay()) {
      history.replaceState(next, "");
      hasOverlaySentinel = false;
      return;
    }
    const current = history.state;
    if (isNavSnapshot(current) && navSnapshotsEqual(current, next)) {
      return;
    }
    history.pushState(next, "");
  };

  const replace = (): void => {
    if (!initialized || isApplyingHistory) return;
    // Never clobber an active overlay sentinel with a view-state replace.
    if (hasOverlaySentinel && getTopOpenOverlay()) return;
    const next = getSnapshot();
    history.replaceState(next, "");
    if (hasOverlaySentinel) {
      hasOverlaySentinel = false;
    }
  };

  const handlePopState = (state: unknown): void => {
    hasOverlaySentinel = false;
    const top = getTopOpenOverlay();
    if (top) {
      top.close();
      // If another overlay remains open underneath (e.g. detail modal under
      // confirm modal), push a fresh sentinel so the next Back dismisses it too.
      ensureOverlaySentinel();
      return;
    }
    if (!isNavSnapshot(state)) return;
    isApplyingHistory = true;
    try {
      applySnapshot(state);
    } finally {
      isApplyingHistory = false;
    }
  };

  return {
    init,
    push,
    replace,
    ensureOverlaySentinel,
    handlePopState,
  };
}

let activeController: NavController | null = null;

export function setActiveNavController(controller: NavController | null): void {
  activeController = controller;
}

export function pushNavState(): void {
  activeController?.push();
}

export function replaceNavState(): void {
  activeController?.replace();
}

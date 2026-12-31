/**
 * Browser History API helper for in-session Back/Forward navigation.
 *
 * Tracks main view state (active tab + active filter/project view) in
 * `history.state` without modifying the URL. Also coordinates overlay sentinel
 * entries so Android Back dismisses open modals/sheets cleanly without leaving
 * dead Back/Forward entries when overlays are closed manually or followed by
 * direct navigation.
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
  back?: () => void;
}

const VALID_TABS: ReadonlySet<string> = new Set(["next", "projects", "lists"]);

export function cloneFilterState(filter: FilterState): FilterState {
  return {
    open: Boolean(filter.open),
    projectId: filter.projectId || null,
    noProject: Boolean(filter.noProject),
    tags: Array.isArray(filter.tags) ? [...filter.tags] : [],
    query: typeof filter.query === "string" ? filter.query : "",
    includeDone: Boolean(filter.includeDone),
    blockedOnly: Boolean(filter.blockedOnly),
    upcoming: Boolean(filter.upcoming),
    showLater: Boolean(filter.showLater),
    scope: typeof filter.scope === "string" && filter.scope.trim() ? filter.scope.trim() : null,
  };
}

export function hasActiveFilterCriteria(filter: FilterState): boolean {
  return Boolean(
    filter.projectId ||
      filter.noProject ||
      (Array.isArray(filter.tags) && filter.tags.length > 0) ||
      (typeof filter.query === "string" && filter.query.trim().length > 0) ||
      filter.includeDone ||
      filter.blockedOnly ||
      filter.upcoming ||
      filter.showLater ||
      (typeof filter.scope === "string" && filter.scope.trim().length > 0)
  );
}

/**
 * Normalize a snapshot for history storage and equality checks.
 * An empty Find bar (`open: true` with no active filter criteria) is collapsed
 * to `open: false` so Back/Forward never stops on an invisible/empty bar toggle.
 */
export function normalizeNavSnapshot(snap: NavSnapshot): NavSnapshot {
  const filter = cloneFilterState(snap.filter);
  const trimmedQuery = filter.query.trim();
  const hasFilter =
    Boolean(filter.projectId) ||
    filter.noProject ||
    filter.tags.length > 0 ||
    trimmedQuery.length > 0 ||
    filter.includeDone ||
    filter.blockedOnly ||
    filter.upcoming ||
    filter.showLater ||
    Boolean(filter.scope);
  filter.query = trimmedQuery;
  filter.open = hasFilter;
  if (!filter.upcoming) {
    filter.showLater = false;
  }
  return {
    hhNav: true,
    tab: snap.tab,
    filter,
  };
}

export function createNavSnapshot(tab: ActiveTab, filter: FilterState): NavSnapshot {
  return normalizeNavSnapshot({
    hhNav: true,
    tab,
    filter,
  });
}

export function isNavSnapshot(value: unknown): value is NavSnapshot {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (v.hhNav !== true) return false;
  if (typeof v.tab !== "string" || !VALID_TABS.has(v.tab)) return false;
  if (!v.filter || typeof v.filter !== "object") return false;
  return true;
}

export function isOverlaySentinel(value: unknown): value is OverlaySentinel {
  return Boolean(value && typeof value === "object" && (value as Record<string, unknown>).hhOverlay === true);
}

export function navSnapshotsEqual(a: NavSnapshot, b: NavSnapshot): boolean {
  const na = normalizeNavSnapshot(a);
  const nb = normalizeNavSnapshot(b);
  if (na.tab !== nb.tab) return false;
  const fa = na.filter;
  const fb = nb.filter;
  if (
    fa.open !== fb.open ||
    fa.projectId !== fb.projectId ||
    fa.noProject !== fb.noProject ||
    fa.query !== fb.query ||
    fa.includeDone !== fb.includeDone ||
    fa.blockedOnly !== fb.blockedOnly ||
    fa.upcoming !== fb.upcoming ||
    fa.showLater !== fb.showLater ||
    fa.scope !== fb.scope ||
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
  syncOverlaySentinel: () => void;
  handlePopState: (state: unknown) => void;
}

export function createNavController(options: NavControllerOptions): NavController {
  const { history, getSnapshot, applySnapshot, getTopOpenOverlay } = options;
  let hasOverlaySentinel = false;
  let poppingStaleSentinel = false;
  let pendingPush: NavSnapshot | null = null;
  let isApplyingHistory = false;
  let initialized = false;

  const commitPush = (next: NavSnapshot): void => {
    const normalized = normalizeNavSnapshot(next);
    if (hasOverlaySentinel && !getTopOpenOverlay()) {
      history.replaceState(normalized, "");
      hasOverlaySentinel = false;
      return;
    }
    const current = history.state;
    if (isNavSnapshot(current) && navSnapshotsEqual(current, normalized)) {
      return;
    }
    history.pushState(normalized, "");
  };

  const syncOverlaySentinel = (): void => {
    if (!initialized || isApplyingHistory) return;
    if (getTopOpenOverlay()) {
      if (!hasOverlaySentinel && !poppingStaleSentinel) {
        const sentinel: OverlaySentinel = { hhOverlay: true };
        history.pushState(sentinel, "");
        hasOverlaySentinel = true;
      }
      return;
    }
    // Overlay closed manually (X button, Escape, Save, backdrop click).
    // Pop the sentinel immediately so the next Back press navigates views
    // instead of requiring an extra no-op Back/Forward step.
    if (hasOverlaySentinel) {
      hasOverlaySentinel = false;
      if (isOverlaySentinel(history.state) && typeof history.back === "function") {
        poppingStaleSentinel = true;
        history.back();
      }
    }
  };

  const init = (): void => {
    initialized = true;
    const snap = normalizeNavSnapshot(getSnapshot());
    history.replaceState(snap, "");
  };

  const push = (): void => {
    if (!initialized || isApplyingHistory) return;
    const next = normalizeNavSnapshot(getSnapshot());
    if (poppingStaleSentinel) {
      pendingPush = next;
      return;
    }
    commitPush(next);
  };

  const replace = (): void => {
    if (!initialized || isApplyingHistory) return;
    // Never clobber an active overlay sentinel with a view-state replace.
    if (hasOverlaySentinel && getTopOpenOverlay()) return;
    if (poppingStaleSentinel) return;
    const next = normalizeNavSnapshot(getSnapshot());
    history.replaceState(next, "");
    if (hasOverlaySentinel) {
      hasOverlaySentinel = false;
    }
  };

  const handlePopState = (state: unknown): void => {
    if (poppingStaleSentinel) {
      poppingStaleSentinel = false;
      const queued = pendingPush;
      pendingPush = null;
      if (getTopOpenOverlay()) {
        // User reopened an overlay while the stale pop was in flight.
        syncOverlaySentinel();
        return;
      }
      if (queued) {
        commitPush(queued);
      }
      return;
    }

    hasOverlaySentinel = false;
    const top = getTopOpenOverlay();
    if (top) {
      top.close();
      // If another overlay remains open underneath (e.g. detail modal under
      // confirm modal), push a fresh sentinel so the next Back dismisses it too.
      syncOverlaySentinel();
      return;
    }
    if (!isNavSnapshot(state)) return;

    const current = normalizeNavSnapshot(getSnapshot());
    if (navSnapshotsEqual(current, state)) return;

    isApplyingHistory = true;
    try {
      applySnapshot(normalizeNavSnapshot(state));
    } finally {
      isApplyingHistory = false;
    }
  };

  return {
    init,
    push,
    replace,
    syncOverlaySentinel,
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

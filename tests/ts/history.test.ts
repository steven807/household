import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  cloneFilterState,
  createNavController,
  createNavSnapshot,
  isNavSnapshot,
  isOverlaySentinel,
  navSnapshotsEqual,
  normalizeNavSnapshot,
} from "../../src/household/static/ui/ts/history.ts";
import type { ActiveTab, FilterState } from "../../src/household/static/ui/ts/types.ts";

function emptyFilter(): FilterState {
  return {
    open: false,
    projectId: null,
    noProject: false,
    tags: [],
    query: "",
    includeDone: false,
    blockedOnly: false,
    upcoming: false,
    showLater: false,
    scope: null,
  };
}

class FakeHistory {
  stack: unknown[] = [null];
  index = 0;
  backCalls = 0;

  get state(): unknown {
    return this.stack[this.index];
  }

  pushState(data: unknown, _unused: string): void {
    this.stack = this.stack.slice(0, this.index + 1);
    this.stack.push(data);
    this.index = this.stack.length - 1;
  }

  replaceState(data: unknown, _unused: string): void {
    this.stack[this.index] = data;
  }

  back(): unknown {
    assert.ok(this.index > 0, "cannot go back past start of history");
    this.backCalls += 1;
    this.index -= 1;
    return this.state;
  }

  forward(): unknown {
    assert.ok(this.index < this.stack.length - 1, "cannot go forward past end of history");
    this.index += 1;
    return this.state;
  }
}

describe("history.ts helpers", () => {
  it("clones filter tags so later mutations do not corrupt snapshots", () => {
    const filter = { ...emptyFilter(), open: true, tags: ["errands"] };
    const snap = createNavSnapshot("next", filter);
    filter.tags.push("home");
    filter.query = "milk";

    assert.deepEqual(snap.filter.tags, ["errands"]);
    assert.equal(snap.filter.query, "");
    assert.equal(isNavSnapshot(snap), true);
  });

  it("normalizes empty filter bars and whitespace queries so no-op states collapse", () => {
    const closed = createNavSnapshot("next", emptyFilter());
    const emptyOpen = createNavSnapshot("next", { ...emptyFilter(), open: true, query: "   " });
    const strayShowLater = normalizeNavSnapshot({
      hhNav: true,
      tab: "next",
      filter: { ...emptyFilter(), open: true, showLater: false },
    });

    assert.equal(emptyOpen.filter.open, false);
    assert.equal(emptyOpen.filter.query, "");
    assert.equal(navSnapshotsEqual(closed, emptyOpen), true);
    assert.equal(navSnapshotsEqual(closed, strayShowLater), true);
  });

  it("validates and compares navigation snapshots", () => {
    assert.equal(isNavSnapshot(null), false);
    assert.equal(isNavSnapshot({ hhOverlay: true }), false);
    assert.equal(isOverlaySentinel({ hhOverlay: true }), true);
    assert.equal(isOverlaySentinel(null), false);
    assert.equal(isNavSnapshot({ hhNav: true, tab: "bogus", filter: emptyFilter() }), false);

    const a = createNavSnapshot("projects", { ...emptyFilter(), open: true, projectId: "p-1", tags: ["a", "b"] });
    const b = createNavSnapshot("projects", { ...emptyFilter(), open: true, projectId: "p-1", tags: ["a", "b"] });
    const c = createNavSnapshot("projects", { ...emptyFilter(), open: true, projectId: "p-1", tags: ["a", "c"] });
    const d = createNavSnapshot("lists", { ...emptyFilter(), open: true, projectId: "p-1", tags: ["a", "b"] });

    assert.equal(navSnapshotsEqual(a, b), true);
    assert.equal(navSnapshotsEqual(a, c), false);
    assert.equal(navSnapshotsEqual(a, d), false);
    assert.equal(
      navSnapshotsEqual(
        { hhNav: true, tab: "next", filter: { ...emptyFilter(), open: true, scope: "Judith" } },
        { hhNav: true, tab: "next", filter: { ...emptyFilter(), open: true, scope: "Steven" } }
      ),
      false
    );
  });

  it("supports Back and Forward across tabs and project/filter views without duplicates", () => {
    const history = new FakeHistory();
    let tab: ActiveTab = "next";
    let filter = emptyFilter();
    const applied: Array<{ tab: ActiveTab; filter: FilterState }> = [];

    const controller = createNavController({
      history,
      getSnapshot: () => createNavSnapshot(tab, filter),
      applySnapshot: (snap) => {
        tab = snap.tab;
        filter = cloneFilterState(snap.filter);
        applied.push({ tab, filter });
        // Simulate re-entrant push attempt inside render/state handlers
        controller.push();
      },
      getTopOpenOverlay: () => null,
    });

    controller.init();
    assert.equal(history.stack.length, 1);

    // Duplicate push (including opening an empty filter bar) is ignored
    controller.push();
    filter = { ...emptyFilter(), open: true, query: "  " };
    controller.push();
    assert.equal(history.stack.length, 1);

    // Switch to Projects tab
    tab = "projects";
    filter = emptyFilter();
    controller.push();
    assert.equal(history.stack.length, 2);

    // Open a project
    filter = { ...emptyFilter(), open: true, projectId: "p-42" };
    controller.push();
    assert.equal(history.stack.length, 3);

    // Typing updates current entry in place via replace()
    filter = { ...filter, query: "paint" };
    controller.replace();
    assert.equal(history.stack.length, 3);

    // Back -> Projects tab
    controller.handlePopState(history.back());
    assert.equal(tab, "projects");
    assert.equal(filter.projectId, null);
    assert.equal(history.stack.length, 3);

    // Back -> Next tab
    controller.handlePopState(history.back());
    assert.equal(tab, "next");
    assert.equal(history.stack.length, 3);

    // Forward -> Projects tab
    controller.handlePopState(history.forward());
    assert.equal(tab, "projects");

    // Forward -> Project p-42 with replaced search query
    controller.handlePopState(history.forward());
    assert.equal(tab, "projects");
    assert.equal(filter.projectId, "p-42");
    assert.equal(filter.query, "paint");
    assert.equal(applied.length, 4);
  });

  it("coordinates overlay sentinels and avoids dead entries on direct navigation", () => {
    const history = new FakeHistory();
    let tab: ActiveTab = "projects";
    let filter = emptyFilter();
    const overlays: string[] = [];

    const controller = createNavController({
      history,
      getSnapshot: () => createNavSnapshot(tab, filter),
      applySnapshot: (snap) => {
        tab = snap.tab;
        filter = cloneFilterState(snap.filter);
      },
      getTopOpenOverlay: () =>
        overlays.length
          ? {
              id: overlays[overlays.length - 1],
              close: () => {
                overlays.pop();
              },
            }
          : null,
    });

    controller.init();

    // Open two stacked overlays (e.g. detail modal + confirm modal)
    overlays.push("detail-modal");
    controller.syncOverlaySentinel();
    assert.equal(history.stack.length, 2);

    overlays.push("confirm-modal");
    controller.syncOverlaySentinel();
    assert.equal(history.stack.length, 2); // single sentinel

    // Back closes confirm-modal and re-arms sentinel for detail-modal
    controller.handlePopState(history.back());
    assert.deepEqual(overlays, ["detail-modal"]);
    assert.equal(history.stack.length, 2);
    assert.deepEqual(history.state, { hhOverlay: true });

    // User clicks "View Tasks" inside project modal: closes overlay then pushes project filter
    overlays.pop();
    filter = { ...emptyFilter(), open: true, projectId: "p-99" };
    controller.push();
    assert.equal(history.stack.length, 2); // overwrote sentinel instead of stacking

    // Single Back returns straight to Projects tab with no dead click
    controller.handlePopState(history.back());
    assert.equal(tab, "projects");
    assert.equal(filter.projectId, null);
  });

  it("pops the stale overlay sentinel when closed manually so Back/Forward take one press", () => {
    const history = new FakeHistory();
    let tab: ActiveTab = "next";
    let filter = emptyFilter();
    let overlayOpen = false;
    let appliedCount = 0;

    const controller = createNavController({
      history,
      getSnapshot: () => createNavSnapshot(tab, filter),
      applySnapshot: (snap) => {
        appliedCount += 1;
        tab = snap.tab;
        filter = cloneFilterState(snap.filter);
      },
      getTopOpenOverlay: () =>
        overlayOpen
          ? {
              id: "detail-modal",
              close: () => {
                overlayOpen = false;
              },
            }
          : null,
    });

    controller.init();
    tab = "projects";
    controller.push();
    assert.equal(history.stack.length, 2);

    // Open modal and close via X / Escape
    overlayOpen = true;
    controller.syncOverlaySentinel();
    assert.equal(history.stack.length, 3);
    assert.deepEqual(history.state, { hhOverlay: true });

    overlayOpen = false;
    controller.syncOverlaySentinel();
    assert.equal(history.backCalls, 1);
    assert.equal(history.index, 1);

    // Async popstate from popping the stale sentinel does not re-render or move tabs
    controller.handlePopState(history.state);
    assert.equal(tab, "projects");
    assert.equal(appliedCount, 0);

    // One Back goes straight to Next; one Forward goes straight back to Projects
    controller.handlePopState(history.back());
    assert.equal(tab, "next");
    controller.handlePopState(history.forward());
    assert.equal(tab, "projects");
  });

  it("queues a tab push if it happens while a stale sentinel back() is in flight", () => {
    const history = new FakeHistory();
    let tab: ActiveTab = "next";
    let filter = emptyFilter();
    let overlayOpen = false;

    const controller = createNavController({
      history,
      getSnapshot: () => createNavSnapshot(tab, filter),
      applySnapshot: (snap) => {
        tab = snap.tab;
        filter = cloneFilterState(snap.filter);
      },
      getTopOpenOverlay: () =>
        overlayOpen
          ? {
              id: "detail-modal",
              close: () => {
                overlayOpen = false;
              },
            }
          : null,
    });

    controller.init();
    overlayOpen = true;
    controller.syncOverlaySentinel();
    overlayOpen = false;
    controller.syncOverlaySentinel(); // triggers back() asynchronously

    // User clicks Lists tab before popstate fires
    tab = "lists";
    controller.push();

    // Now the stale sentinel's popstate arrives
    controller.handlePopState(history.state);
    assert.equal(history.stack.length, 2);
    assert.equal(history.index, 1);
    assert.equal(tab, "lists");

    // One Back returns straight to Next
    controller.handlePopState(history.back());
    assert.equal(tab, "next");
  });

  it("does not clobber an active overlay sentinel during replace()", () => {
    const history = new FakeHistory();
    let tab: ActiveTab = "next";
    let filter = emptyFilter();
    let overlayOpen = false;

    const controller = createNavController({
      history,
      getSnapshot: () => createNavSnapshot(tab, filter),
      applySnapshot: (snap) => {
        tab = snap.tab;
        filter = cloneFilterState(snap.filter);
      },
      getTopOpenOverlay: () =>
        overlayOpen
          ? {
              id: "detail-modal",
              close: () => {
                overlayOpen = false;
              },
            }
          : null,
    });

    controller.init();
    overlayOpen = true;
    controller.syncOverlaySentinel();
    controller.replace();
    assert.deepEqual(history.state, { hhOverlay: true });
  });
});

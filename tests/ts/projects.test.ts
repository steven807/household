import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  getProjectCounts,
  isProjectInferredBlocked,
  sortProjects,
} from "../../src/household/static/ui/ts/projects.ts";
import type { Dependency, Project, Task } from "../../src/household/static/ui/ts/types.ts";

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: overrides.id ?? "p-1",
    title: overrides.title ?? "Project",
    scope: overrides.scope ?? "Shared",
    status: overrides.status ?? "active",
    priority: overrides.priority ?? "medium",
    description: overrides.description ?? "",
    created_at: overrides.created_at ?? "2026-01-01T00:00:00Z",
    updated_at: overrides.updated_at ?? "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: overrides.id ?? "t-1",
    project_id: overrides.project_id ?? "p-1",
    title: overrides.title ?? "Task",
    scope: overrides.scope ?? "Shared",
    status: overrides.status ?? "todo",
    priority: overrides.priority ?? "medium",
    description: overrides.description ?? "",
    created_at: overrides.created_at ?? "2026-01-01T00:00:00Z",
    updated_at: overrides.updated_at ?? "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

const dummyBlocker: Dependency = {
  id: "d-1",
  task_id: "t-1",
  dep_type: "external",
  target: "Vendor callback",
  status: "pending",
};

describe("sortProjects", () => {
  it("sorts primarily by priority, then most-recently-modified, then title", () => {
    const projects = [
      makeProject({ id: "low-new", title: "Low New", priority: "low", updated_at: "2026-12-26T12:00:00Z" }),
      makeProject({ id: "med-old", title: "Med Old", priority: "medium", updated_at: "2026-12-20T12:00:00Z" }),
      makeProject({ id: "med-new-b", title: "B", priority: "medium", updated_at: "2026-12-25T12:00:00Z" }),
      makeProject({ id: "med-new-a", title: "A", priority: "medium", updated_at: "2026-12-25T12:00:00Z" }),
      makeProject({ id: "high-old", title: "High Old", priority: "high", updated_at: "2026-01-01T12:00:00Z" }),
      makeProject({ id: "high-new", title: "High New", priority: "high", updated_at: "2026-02-01T12:00:00Z" }),
    ];
    const tasks = [
      // Bumping med-old via recent task activity moves it ahead of med-new-* within medium priority,
      // but still below high-old.
      makeTask({ id: "t-bump", project_id: "med-old", updated_at: "2026-12-26T18:00:00Z" }),
    ];

    const sorted = sortProjects(projects, tasks).map((p) => p.id);
    assert.deepEqual(sorted, [
      "high-new",
      "high-old",
      "med-old",
      "med-new-a",
      "med-new-b",
      "low-new",
    ]);
  });

  it("keeps queued projects at the top of their own priority bucket", () => {
    const projects = [
      makeProject({ id: "high-real", priority: "high", updated_at: "2026-12-26T12:00:00Z" }),
      makeProject({ id: "med-queued", priority: "medium", _queued: true, updated_at: "2026-01-01T00:00:00Z" }),
      makeProject({ id: "med-real", priority: "medium", updated_at: "2026-12-26T12:00:00Z" }),
    ];
    assert.deepEqual(
      sortProjects(projects, []).map((p) => p.id),
      ["high-real", "med-queued", "med-real"]
    );
  });
});

describe("isProjectInferredBlocked", () => {
  it("returns true when all incomplete tasks in an active project are blocked", () => {
    const project = makeProject({ id: "p-1", status: "active" });
    const tasks = [
      makeTask({ id: "t-1", status: "todo", blockers: [dummyBlocker] }),
      makeTask({ id: "t-2", status: "in_progress", blockers: [dummyBlocker] }),
      makeTask({ id: "t-3", status: "done" }),
      makeTask({ id: "t-4", status: "cancelled" }),
    ];
    assert.equal(isProjectInferredBlocked(project, getProjectCounts(tasks)), true);
  });

  it("returns false for empty projects or projects with only completed tasks", () => {
    const project = makeProject({ id: "p-1", status: "active" });
    assert.equal(isProjectInferredBlocked(project, getProjectCounts([])), false);
    assert.equal(
      isProjectInferredBlocked(project, getProjectCounts([makeTask({ status: "done" })])),
      false
    );
  });

  it("returns false when any incomplete task is unblocked or on hold", () => {
    const project = makeProject({ id: "p-1", status: "active" });
    const withNext = [
      makeTask({ id: "t-1", status: "todo", blockers: [dummyBlocker] }),
      makeTask({ id: "t-2", status: "todo", blockers: [] }),
    ];
    assert.equal(isProjectInferredBlocked(project, getProjectCounts(withNext)), false);

    const withOnHold = [
      makeTask({ id: "t-1", status: "todo", blockers: [dummyBlocker] }),
      makeTask({ id: "t-2", status: "on_hold" }),
    ];
    assert.equal(isProjectInferredBlocked(project, getProjectCounts(withOnHold)), false);
  });

  it("returns false for non-active or queued projects", () => {
    const blockedTasks = [makeTask({ id: "t-1", status: "todo", blockers: [dummyBlocker] })];
    const counts = getProjectCounts(blockedTasks);
    assert.equal(isProjectInferredBlocked(makeProject({ status: "on_hold" }), counts), false);
    assert.equal(isProjectInferredBlocked(makeProject({ status: "completed" }), counts), false);
    assert.equal(isProjectInferredBlocked(makeProject({ status: "archived" }), counts), false);
    assert.equal(isProjectInferredBlocked(makeProject({ status: "list" }), counts), false);
    assert.equal(isProjectInferredBlocked(makeProject({ status: "active", _queued: true }), counts), false);
  });
});

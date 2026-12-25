import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildDependencyCreatePayload,
  buildDependencyResolvePayload,
  buildDependencyUpdatePayload,
  buildProjectCreatePayload,
  buildProjectMovePayload,
  buildProjectUpdatePayload,
  buildTaskCreatePayload,
  buildTaskGraphCreatePayload,
  buildTaskUpdatePayload,
} from "../../src/household/static/ui/ts/payloads.ts";

describe("payloads.ts builders", () => {
  it("buildProjectCreatePayload omits clear_place", () => {
    const payload = buildProjectCreatePayload({
      title: "Kitchen remodel",
      scope: "Shared",
      priority: "high",
      status: "active",
      place: null,
      notes: "Get quotes",
      actor: "Alice",
    });
    assert.equal(payload.title, "Kitchen remodel");
    assert.equal(payload.place, null);
    assert.equal("clear_place" in payload, false);
    assert.deepEqual(payload.metadata, { notes: "Get quotes" });

    const withPlace = buildProjectCreatePayload({
      title: "Errands",
      place: "grocery",
      actor: "Alice",
    });
    assert.equal(withPlace.place, "grocery");
    assert.equal("clear_place" in withPlace, false);
  });

  it("buildProjectUpdatePayload includes clear_place only when place field is present", () => {
    const cleared = buildProjectUpdatePayload({
      title: "Kitchen remodel",
      hasPlaceField: true,
      place: null,
      actor: "Alice",
    });
    assert.equal(cleared.place, null);
    assert.equal(cleared.clear_place, true);

    const set = buildProjectUpdatePayload({
      title: "Kitchen remodel",
      hasPlaceField: true,
      place: "home",
      actor: "Alice",
    });
    assert.equal(set.place, "home");
    assert.equal(set.clear_place, false);

    const omitted = buildProjectUpdatePayload({
      title: "Kitchen remodel",
      hasPlaceField: false,
      actor: "Alice",
    });
    assert.equal("clear_place" in omitted, false);
  });

  it("buildTaskCreatePayload omits all clear_* fields", () => {
    const payload = buildTaskCreatePayload({
      title: "Buy paint",
      description: "",
      projectId: "p-1",
      scope: "Shared",
      priority: "medium",
      includePlace: true,
      place: "inherit",
      dueAt: "2026-12-31",
      deferUntil: null,
      recurrence: null,
      remindAt: null,
      tags: ["errands"],
      clientRequestId: "req-123",
      notes: "Eggshell finish",
      checklist: [{ id: "c1", text: "Primer", done: false }],
      checklistOrdered: true,
      actor: "Alice",
    });
    assert.equal(payload.place, "inherit");
    for (const key of Object.keys(payload)) {
      assert.equal(key.startsWith("clear_"), false, `unexpected key ${key}`);
    }
    assert.equal(payload.client_request_id, "req-123");
  });

  it("buildTaskGraphCreatePayload attaches blockers array without clear_* keys", () => {
    const blocker = buildDependencyCreatePayload({
      depType: "date",
      unlockAt: "2026-12-30",
      actor: "Alice",
    });
    assert.ok(blocker);
    const graph = buildTaskGraphCreatePayload(
      {
        title: "Paint walls",
        includePlace: true,
        place: null,
        actor: "Alice",
      },
      [blocker]
    );
    assert.equal(graph.place, "inherit");
    assert.equal("clear_place" in graph, false);
    assert.deepEqual(graph.blockers, [blocker]);
  });

  it("buildTaskUpdatePayload computes clear_* flags accurately", () => {
    const cleared = buildTaskUpdatePayload({
      title: "Buy paint",
      projectId: null,
      hasPlaceField: true,
      place: "inherit",
      dueAt: null,
      deferUntil: null,
      recurrence: null,
      remindAt: null,
      tags: [],
      notes: "",
      actor: "Alice",
    });
    assert.equal(cleared.clear_project, true);
    assert.equal(cleared.clear_place, true);
    assert.equal(cleared.clear_due_at, true);
    assert.equal(cleared.clear_defer_until, true);
    assert.equal(cleared.clear_recurrence, true);
    assert.equal(cleared.clear_remind_at, true);

    const set = buildTaskUpdatePayload({
      title: "Buy paint",
      projectId: "p-1",
      hasPlaceField: true,
      place: "hardware",
      dueAt: "2026-12-31",
      deferUntil: "2026-12-26",
      recurrence: { freq: "weekly", interval: 1 },
      remindAt: "2026-12-31T09:00:00Z",
      tags: ["home"],
      notes: "Notes",
      actor: "Alice",
    });
    assert.equal(set.clear_project, false);
    assert.equal(set.clear_place, false);
    assert.equal(set.clear_due_at, false);
    assert.equal(set.clear_defer_until, false);
    assert.equal(set.clear_recurrence, false);
    assert.equal(set.clear_remind_at, false);
  });

  it("buildDependencyCreatePayload validates required fields per depType", () => {
    assert.equal(buildDependencyCreatePayload({ depType: "", actor: "Alice" }), null);
    assert.equal(buildDependencyCreatePayload({ depType: "task", actor: "Alice" }), null);
    assert.deepEqual(
      buildDependencyCreatePayload({ depType: "task", targetTaskId: "t-2", actor: "Alice" }),
      { dep_type: "task", actor: "Alice", target_task_id: "t-2" }
    );
    assert.equal(buildDependencyCreatePayload({ depType: "date", actor: "Alice" }), null);
    assert.deepEqual(
      buildDependencyCreatePayload({ depType: "date", unlockAt: "2026-12-30", actor: "Alice" }),
      { dep_type: "date", actor: "Alice", unlock_at: "2026-12-30" }
    );
    assert.equal(buildDependencyCreatePayload({ depType: "email", actor: "Alice" }), null);
    assert.deepEqual(
      buildDependencyCreatePayload({ depType: "email", sourceQuery: "from:bank", actor: "Alice" }),
      {
        dep_type: "email",
        actor: "Alice",
        description: "Waiting on email (from:bank)",
        source_query: "from:bank",
      }
    );
  });

  it("buildProjectMovePayload, buildDependencyUpdatePayload, buildDependencyResolvePayload", () => {
    assert.deepEqual(buildProjectMovePayload({ newScope: "Shared", actor: "Alice" }), {
      new_scope: "Shared",
      cascade_tasks: "none",
      actor: "Alice",
    });
    assert.deepEqual(buildDependencyUpdatePayload({ sourceQuery: "from:boss", actor: "Alice" }), {
      actor: "Alice",
      source_query: "from:boss",
    });
    assert.deepEqual(buildDependencyResolvePayload({ satisfiedBy: "Alice" }), {
      status: "satisfied",
      satisfied_by: "Alice",
    });
  });
});

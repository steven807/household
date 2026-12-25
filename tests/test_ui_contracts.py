"""Contract tests validating actual UI TypeScript payloads against Pydantic models."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest
from pydantic import BaseModel

from household.web import (
    DependencyCreate,
    DependencyResolve,
    DependencyUpdate,
    ProjectCreate,
    ProjectMove,
    ProjectUpdate,
    TaskCreate,
    TaskGraphCreate,
    TaskUpdate,
)

ROOT = Path(__file__).resolve().parents[1]
PAYLOADS_TS = ROOT / "src" / "household" / "static" / "ui" / "ts" / "payloads.ts"

_MODEL_MAP: dict[str, type[BaseModel]] = {
    "ProjectCreate": ProjectCreate,
    "ProjectUpdate": ProjectUpdate,
    "ProjectMove": ProjectMove,
    "TaskCreate": TaskCreate,
    "TaskGraphCreate": TaskGraphCreate,
    "TaskUpdate": TaskUpdate,
    "DependencyCreate": DependencyCreate,
    "DependencyUpdate": DependencyUpdate,
    "DependencyResolve": DependencyResolve,
}


def test_ui_payload_builders_match_pydantic_models() -> None:
    node = shutil.which("node")
    if not node:
        pytest.skip("node binary not available")

    script = f"""
import {{
  buildDependencyCreatePayload,
  buildDependencyResolvePayload,
  buildDependencyUpdatePayload,
  buildProjectCreatePayload,
  buildProjectMovePayload,
  buildProjectUpdatePayload,
  buildTaskCreatePayload,
  buildTaskGraphCreatePayload,
  buildTaskUpdatePayload,
}} from {json.dumps(PAYLOADS_TS.as_uri())};

const cases = [
  {{ model: "ProjectCreate", name: "minimal", payload: buildProjectCreatePayload({{ title: "P", actor: "Alice" }}) }},
  {{ model: "ProjectCreate", name: "with_null_place", payload: buildProjectCreatePayload({{ title: "P", scope: "Shared", priority: "high", status: "list", place: null, notes: "n", actor: "Alice" }}) }},
  {{ model: "ProjectCreate", name: "with_place", payload: buildProjectCreatePayload({{ title: "P", place: "home", actor: "Alice" }}) }},
  {{ model: "ProjectUpdate", name: "clear_place", payload: buildProjectUpdatePayload({{ title: "P", hasPlaceField: true, place: null, actor: "Alice" }}) }},
  {{ model: "ProjectUpdate", name: "set_place", payload: buildProjectUpdatePayload({{ title: "P", hasPlaceField: true, place: "work", status: "completed", actor: "Alice" }}) }},
  {{ model: "ProjectUpdate", name: "no_place_field", payload: buildProjectUpdatePayload({{ title: "P", hasPlaceField: false, actor: "Alice" }}) }},
  {{ model: "ProjectMove", name: "default", payload: buildProjectMovePayload({{ newScope: "Shared", actor: "Alice" }}) }},
  {{ model: "TaskCreate", name: "quick_add", payload: buildTaskCreatePayload({{ title: "T", projectId: "p-1", scope: "Shared", priority: "inherit", tags: ["a"], actor: "Alice" }}) }},
  {{ model: "TaskCreate", name: "modal_full", payload: buildTaskCreatePayload({{ title: "T", description: "", projectId: null, scope: "Shared", priority: "medium", includePlace: true, place: "inherit", dueAt: "2026-12-31", deferUntil: null, recurrence: null, remindAt: null, tags: ["a"], clientRequestId: "req-1", notes: "n", checklist: [], checklistOrdered: false, actor: "Alice" }}) }},
  {{ model: "TaskCreate", name: "blocker_quick_create", payload: buildTaskCreatePayload({{ title: "B", projectId: "p-1", scope: "Shared", priority: "inherit", place: "home", actor: "Alice" }}) }},
  {{ model: "TaskGraphCreate", name: "with_blocker", payload: buildTaskGraphCreatePayload({{ title: "T", includePlace: true, place: null, actor: "Alice" }}, [buildDependencyCreatePayload({{ depType: "date", unlockAt: "2026-12-30", actor: "Alice" }})]) }},
  {{ model: "TaskUpdate", name: "clear_all", payload: buildTaskUpdatePayload({{ title: "T", projectId: null, hasPlaceField: true, place: "inherit", dueAt: null, deferUntil: null, recurrence: null, remindAt: null, tags: [], notes: "", actor: "Alice" }}) }},
  {{ model: "TaskUpdate", name: "set_all", payload: buildTaskUpdatePayload({{ title: "T", projectId: "p-1", hasPlaceField: true, place: "home", dueAt: "2026-12-31", deferUntil: "2026-12-26", recurrence: {{ frequency: "weekly", interval: 1, mode: "schedule", lead_days: 0, ends_on: "2027-01-31" }}, remindAt: "2026-12-31T09:00:00Z", tags: ["x"], notes: "n", actor: "Alice" }}) }},
  {{ model: "DependencyCreate", name: "task", payload: buildDependencyCreatePayload({{ depType: "task", targetTaskId: "t-2", actor: "Alice" }}) }},
  {{ model: "DependencyCreate", name: "date", payload: buildDependencyCreatePayload({{ depType: "date", unlockAt: "2026-12-30", actor: "Alice" }}) }},
  {{ model: "DependencyCreate", name: "email", payload: buildDependencyCreatePayload({{ depType: "email", sourceQuery: "from:bank", actor: "Alice" }}) }},
  {{ model: "DependencyUpdate", name: "source_query", payload: buildDependencyUpdatePayload({{ sourceQuery: "from:boss", actor: "Alice" }}) }},
  {{ model: "DependencyResolve", name: "default", payload: buildDependencyResolvePayload({{ satisfiedBy: "Alice" }}) }},
];

console.log(JSON.stringify(cases));
"""
    proc = subprocess.run(
        [node, "--input-type=module", "-e", script],
        capture_output=True,
        text=True,
        check=True,
    )
    cases = json.loads(proc.stdout)
    assert len(cases) > 0

    for case in cases:
        model_cls = _MODEL_MAP[case["model"]]
        payload = case["payload"]
        assert payload is not None, f"{case['model']}.{case['name']} returned null"
        # Raises pydantic.ValidationError (including extra_forbidden) on any mismatch
        model_cls.model_validate(payload)

"""Tests for Phase 0 place-based presence tracking, Geofency webhook, and CLI."""

from __future__ import annotations

import base64
import json
import os
import stat
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from household.auth import enable_web_auth
from household.cli import main as cli_main
from household.db import SCHEMA_VERSION, connect, init_db
from household.engine import HouseholdEngine
from household.presence import (
    get_geofency_status,
    list_presence,
    normalize_place_slug,
    parse_geofency_event,
    revoke_geofency_token,
    set_geofency_token,
    verify_geofency_token,
)
from household.web import create_app


def test_schema_v7_creates_member_presence(tmp_path: Path) -> None:
    db_path = tmp_path / "household.db"
    init_db(db_path)
    conn = connect(db_path)
    try:
        v = conn.execute("SELECT MAX(version) AS v FROM schema_migrations").fetchone()["v"]
        assert v == SCHEMA_VERSION == 7
        # SQLite WAL recommended setting: NORMAL (1) avoids per-commit fsync stalls.
        assert conn.execute("PRAGMA synchronous").fetchone()[0] == 1
        tables = {
            r["name"]
            for r in conn.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            ).fetchall()
        }
        assert "member_presence" in tables
    finally:
        conn.close()


def test_webhook_token_storage_hashing_and_verification(tmp_path: Path) -> None:
    hooks_path = tmp_path / "webhooks.json"

    with pytest.raises(ValueError, match="Unknown household member"):
        set_geofency_token("Nobody", path=hooks_path)
    with pytest.raises(ValueError, match="at least 16 characters"):
        set_geofency_token("Alice", token="short", path=hooks_path)

    status, alice_tok = set_geofency_token("alice", path=hooks_path)
    _, bob_tok = set_geofency_token("Bob", path=hooks_path)
    assert alice_tok != bob_tok
    assert status["members"]["Alice"]["configured"] is True
    assert status["members"]["Bob"]["configured"] is False

    # Plaintext tokens must never be written to disk.
    raw = hooks_path.read_text(encoding="utf-8")
    assert alice_tok not in raw
    assert bob_tok not in raw
    mode = stat.S_IMODE(os.stat(hooks_path).st_mode)
    assert mode == 0o600

    # Status never exposes hashes or plaintext tokens.
    safe_status = get_geofency_status(hooks_path)
    safe_json = json.dumps(safe_status)
    assert "token_sha256" not in safe_json
    assert alice_tok not in safe_json

    assert verify_geofency_token(alice_tok, path=hooks_path) == "Alice"
    assert verify_geofency_token(bob_tok, path=hooks_path) == "Bob"
    assert verify_geofency_token("wrong-token-value", path=hooks_path) is None
    assert verify_geofency_token("", path=hooks_path) is None

    assert revoke_geofency_token("Alice", path=hooks_path) is True
    assert revoke_geofency_token("Alice", path=hooks_path) is False
    assert verify_geofency_token(alice_tok, path=hooks_path) is None
    assert verify_geofency_token(bob_tok, path=hooks_path) == "Bob"


def test_parse_geofency_event_and_normalize_place() -> None:
    assert normalize_place_slug("  My Home! ") == "my-home"
    with pytest.raises(ValueError):
        normalize_place_slug("!!!")

    ev_enter = parse_geofency_event(
        {
            "entry": "1",
            "name": "Home",
            "date": "2026-12-19T16:20:00Z",
            "latitude": "37.7749",
            "longitude": "-122.4194",
            "wifiBSSID": "aa:bb:cc:dd:ee:ff",
            "address": "123 Main St",
        }
    )
    assert ev_enter == {
        "is_test": False,
        "present": True,
        "place": "home",
        "device_date": "2026-12-19T16:20:00Z",
    }

    ev_exit = parse_geofency_event({"entry": 0, "name": "Work Office"})
    assert ev_exit["present"] is False
    assert ev_exit["place"] == "work-office"

    ev_trigger = parse_geofency_event({"trigger": "enter", "location": "Garage"})
    assert ev_trigger["present"] is True
    assert ev_trigger["place"] == "garage"

    ev_test = parse_geofency_event({"entry": "1", "name": "Home"}, is_test_query=True)
    assert ev_test["is_test"] is True
    assert ev_test["present"] is None


def test_geofency_webhook_auth_bypass_payloads_scrubbing_and_logging(tmp_path: Path) -> None:
    db_path = tmp_path / "household.db"
    auth_path = tmp_path / "web_auth.json"
    hooks_path = tmp_path / "webhooks.json"
    _, passphrase = enable_web_auth(trust_tailnet=False, path=auth_path)
    _, alice_tok = set_geofency_token("Alice", path=hooks_path)
    _, bob_tok = set_geofency_token("Bob", path=hooks_path)

    app = create_app(db_path=db_path, auth_path=auth_path, webhooks_path=hooks_path)
    client = TestClient(app)

    # /api/presence still requires normal web auth.
    assert client.get("/api/presence").status_code == 401

    # Webhook bypasses cookie auth, but requires a valid per-member token.
    assert client.post("/api/webhooks/geofency", json={"entry": "1", "name": "Home"}).status_code == 401
    assert (
        client.post(
            "/api/webhooks/geofency",
            headers={"Authorization": "Bearer not-a-valid-token"},
            json={"entry": "1", "name": "Home"},
        ).status_code
        == 401
    )

    # Oversized body rejected cleanly.
    big_payload = {"entry": "1", "name": "Home", "padding": "x" * 20000}
    resp_big = client.post(
        "/api/webhooks/geofency",
        headers={"Authorization": f"Bearer {alice_tok}"},
        json=big_payload,
    )
    assert resp_big.status_code == 413

    # Test Connection ping logs to activity_log without modifying member_presence.
    resp_test = client.post(
        "/api/webhooks/geofency?test=1",
        headers={"Authorization": f"Bearer {alice_tok}"},
        json={"entry": "1", "name": "Home", "latitude": "37.77", "longitude": "-122.41"},
    )
    assert resp_test.status_code == 200
    assert resp_test.json()["test"] is True
    assert list_presence(db_path=db_path) == []

    # JSON enter via Authorization Bearer (GPS fields must be discarded).
    resp_enter = client.post(
        "/api/webhooks/geofency",
        headers={"Authorization": f"Bearer {alice_tok}"},
        json={
            "entry": "1",
            "name": "Home",
            "date": "2026-12-19T16:25:00Z",
            "latitude": "37.7749",
            "longitude": "-122.4194",
            "address": "123 Secret Ln",
            "wifiBSSID": "00:11:22:33:44:55",
        },
    )
    assert resp_enter.status_code == 200
    assert resp_enter.json()["member"] == "Alice"
    assert resp_enter.json()["place"] == "home"
    assert resp_enter.json()["present"] is True
    assert resp_enter.json()["changed"] is True

    # Duplicate enter reports changed=False but is still logged.
    resp_dup = client.post(
        "/api/webhooks/geofency",
        headers={"X-Webhook-Token": alice_tok},
        json={"entry": "1", "name": "Home"},
    )
    assert resp_dup.status_code == 200
    assert resp_dup.json()["changed"] is False

    # Form-encoded exit via query-param token fallback for Bob.
    resp_bob = client.post(
        f"/api/webhooks/geofency?token={bob_tok}",
        data={"entry": "0", "name": "Work"},
    )
    assert resp_bob.status_code == 200
    assert resp_bob.json()["member"] == "Bob"
    assert resp_bob.json()["place"] == "work"
    assert resp_bob.json()["present"] is False

    # Verify authenticated /api/presence returns both rows and /api/config leaks no secrets.
    assert client.post("/api/auth/login", json={"passphrase": passphrase}).status_code == 200
    cfg_json = json.dumps(client.get("/api/config").json())
    assert alice_tok not in cfg_json
    assert "webhook" not in cfg_json.lower()

    rows = client.get("/api/presence").json()
    assert [(r["member"], r["place"], r["present"]) for r in rows] == [
        ("Alice", "home", True),
        ("Bob", "work", False),
    ]

    # Verify activity_log captured all 4 webhook calls with zero GPS/secret leakage.
    engine = HouseholdEngine(db_path=db_path)
    events = engine.list_activity(entity_type="presence", limit=10)
    assert len(events) == 4
    blob = json.dumps(events)
    for forbidden in ("37.7749", "-122.4194", "123 Secret Ln", "00:11:22:33:44:55", alice_tok, bob_tok):
        assert forbidden not in blob


def test_geofency_webhook_basic_auth(tmp_path: Path) -> None:
    db_path = tmp_path / "household.db"
    hooks_path = tmp_path / "webhooks.json"
    _, alice_tok = set_geofency_token("Alice", path=hooks_path)
    set_geofency_token("Bob", path=hooks_path)
    app = create_app(db_path=db_path, webhooks_path=hooks_path)
    client = TestClient(app)

    def _basic(user: str, pw: str) -> dict[str, str]:
        raw = base64.b64encode(f"{user}:{pw}".encode("utf-8")).decode("ascii")
        return {"Authorization": f"Basic {raw}"}

    # Matching member username works.
    r_match = client.post(
        "/api/webhooks/geofency",
        headers=_basic("Alice", alice_tok),
        json={"entry": "1", "name": "Home"},
    )
    assert r_match.status_code == 200
    assert r_match.json()["member"] == "Alice"
    assert r_match.json()["present"] is True

    # Blank or generic username works (token determines member).
    for user in ("", "geofency"):
        r_ok = client.post(
            "/api/webhooks/geofency",
            headers=_basic(user, alice_tok),
            json={"entry": "0", "name": "Home"},
        )
        assert r_ok.status_code == 200
        assert r_ok.json()["member"] == "Alice"
        assert r_ok.json()["present"] is False

    # Mismatched household member username is rejected.
    r_mismatch = client.post(
        "/api/webhooks/geofency",
        headers=_basic("Bob", alice_tok),
        json={"entry": "1", "name": "Home"},
    )
    assert r_mismatch.status_code == 401

    # Malformed base64 / missing colon / empty password are rejected.
    for bad_header in (
        "Basic !!!not-base64!!!",
        f"Basic {base64.b64encode(b'no-colon').decode('ascii')}",
        f"Basic {base64.b64encode(b'Alice:').decode('ascii')}",
        f"Basic {base64.b64encode(b'Alice:wrong-token').decode('ascii')}",
    ):
        r_bad = client.post(
            "/api/webhooks/geofency",
            headers={"Authorization": bad_header},
            json={"entry": "1", "name": "Home"},
        )
        assert r_bad.status_code == 401


def test_geofency_webhook_rate_limits_invalid_tokens(tmp_path: Path) -> None:
    db_path = tmp_path / "household.db"
    hooks_path = tmp_path / "webhooks.json"
    set_geofency_token("Alice", path=hooks_path)
    app = create_app(db_path=db_path, webhooks_path=hooks_path)
    client = TestClient(app)

    for _ in range(10):
        r = client.post(
            "/api/webhooks/geofency",
            headers={"Authorization": "Bearer bad-token", "X-Forwarded-For": "203.0.113.7"},
            json={"entry": "1", "name": "Home"},
        )
        assert r.status_code == 401

    blocked = client.post(
        "/api/webhooks/geofency",
        headers={"Authorization": "Bearer bad-token", "X-Forwarded-For": "203.0.113.7"},
        json={"entry": "1", "name": "Home"},
    )
    assert blocked.status_code == 429
    assert "Retry-After" in blocked.headers


def test_presence_cli_commands(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    db_path = tmp_path / "household.db"
    hooks_path = tmp_path / "webhooks.json"
    monkeypatch.setenv("HOUSEHOLD_WEBHOOKS_PATH", str(hooks_path))

    rc = cli_main(["--db", str(db_path), "--json", "presence", "token", "set", "Alice"])
    assert rc == 0
    out = json.loads(capsys.readouterr().out)
    assert out["status"]["members"]["Alice"]["configured"] is True
    assert len(out["token"]) >= 32

    rc = cli_main(["--db", str(db_path), "--json", "presence", "token", "status"])
    assert rc == 0
    status = json.loads(capsys.readouterr().out)
    assert status["members"]["Alice"]["configured"] is True

    rc = cli_main(["--db", str(db_path), "--json", "presence", "status"])
    assert rc == 0
    assert json.loads(capsys.readouterr().out) == []

    rc = cli_main(["--db", str(db_path), "--json", "presence", "log"])
    assert rc == 0
    assert json.loads(capsys.readouterr().out) == []

    rc = cli_main(["--db", str(db_path), "--json", "presence", "token", "revoke", "Alice"])
    assert rc == 0
    assert json.loads(capsys.readouterr().out)["revoked"] is True

    rc = cli_main(["--json", "skill"])
    assert rc == 0
    skill_data = json.loads(capsys.readouterr().out)
    assert "presence" in skill_data["commands"]


def test_place_inheritance_and_manual_presence_override(tmp_path: Path) -> None:
    db_path = tmp_path / "household.db"
    hooks_path = tmp_path / "webhooks.json"
    _, alice_tok = set_geofency_token("Alice", path=hooks_path)
    app = create_app(db_path=db_path, webhooks_path=hooks_path)
    client = TestClient(app)

    # /api/config exposes non-secret places (defaulting to Home).
    cfg = client.get("/api/config").json()
    assert cfg["places"] == [{"slug": "home", "label": "Home"}]

    # Create a Home-only project.
    proj = client.post(
        "/api/projects",
        json={"title": "House Maintenance", "scope": "Shared", "place": "Home"},
    ).json()
    assert proj["place"] == "home"

    # Task inherits project's place by default.
    t_inherit = client.post(
        "/api/tasks",
        json={"title": "Vacuum stairs", "project_id": proj["id"], "scope": "Shared"},
    ).json()
    assert t_inherit["place"] == "inherit"
    assert t_inherit["project_place"] == "home"
    assert t_inherit["effective_place"] == "home"

    # Task overrides project place to 'any'.
    t_any = client.post(
        "/api/tasks",
        json={"title": "Order furnace filter", "project_id": proj["id"], "scope": "Shared", "place": "any"},
    ).json()
    assert t_any["place"] == "any"
    assert t_any["effective_place"] is None

    # Standalone task defaults to nowhere required unless explicitly set.
    t_solo = client.post(
        "/api/tasks",
        json={"title": "Water plants", "scope": "Alice", "place": "home"},
    ).json()
    assert t_solo["effective_place"] == "home"

    # Clear project place -> inheriting task becomes doable anywhere.
    proj_cleared = client.patch(
        f"/api/projects/{proj['id']}",
        json={"clear_place": True},
    ).json()
    assert proj_cleared["place"] is None
    t_after = client.get(f"/api/tasks?project_id={proj['id']}").json()
    by_id = {t["id"]: t for t in t_after}
    assert by_id[t_inherit["id"]]["effective_place"] is None

    # state_version updates when presence changes.
    engine = HouseholdEngine(db_path=db_path)
    v_before = engine.state_version()
    r_manual = client.post(
        "/api/presence",
        json={"member": "Alice", "place": "home", "present": False},
    )
    assert r_manual.status_code == 200
    assert r_manual.json()["present"] is False
    assert r_manual.json()["stale"] is False
    assert r_manual.json()["source"] == "manual"
    v_after = engine.state_version()
    assert v_after != v_before

    # Simulate a newer webhook arriving with a later timestamp, then a stale manual override.
    conn = connect(db_path)
    try:
        with conn:
            conn.execute(
                "UPDATE member_presence SET present = 1, source = 'geofency', updated_at = '2099-01-01T00:00:00Z' "
                "WHERE member = 'Alice' AND place = 'home'"
            )
    finally:
        conn.close()
    r_stale = client.post(
        "/api/presence",
        json={
            "member": "Alice",
            "place": "home",
            "present": False,
            "expected_updated_at": r_manual.json()["updated_at"],
        },
    )
    assert r_stale.status_code == 200
    assert r_stale.json()["stale"] is True
    assert r_stale.json()["present"] is True
    assert r_stale.json()["source"] == "geofency"

    # Webhook still works cleanly alongside manual override.
    r_hook = client.post(
        "/api/webhooks/geofency",
        headers={"Authorization": f"Bearer {alice_tok}"},
        json={"entry": "0", "name": "Home"},
    )
    assert r_hook.status_code == 200
    assert r_hook.json()["present"] is False


def test_geofency_webhook_tee_forwarding_and_redaction(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    import urllib.request
    from household.presence import (
        add_geofency_forward,
        list_geofency_forwards,
        remove_geofency_forward,
    )

    db_path = tmp_path / "household.db"
    hooks_path = tmp_path / "webhooks.json"
    monkeypatch.setenv("HOUSEHOLD_WEBHOOKS_PATH", str(hooks_path))
    _, alice_tok = set_geofency_token("Alice", path=hooks_path)

    secret_downstream = "super-secret-hubitat-token-xyz"
    fwd_url = f"http://192.0.2.10/apps/api/1/location/alice?access_token={secret_downstream}"
    added = add_geofency_forward("alice", fwd_url, name="Hubitat", method="POST", path=hooks_path)
    assert added["member"] == "Alice"
    assert added["name"] == "hubitat"
    assert secret_downstream not in json.dumps(added)
    assert added["url_redacted"] == "http://192.0.2.10/apps/api/1/location/alice"

    # list_geofency_forwards must redact query params/tokens.
    listed = list_geofency_forwards(path=hooks_path)
    assert len(listed) == 1
    assert secret_downstream not in json.dumps(listed)

    # Rotating token must preserve forwarding targets.
    _, alice_tok = set_geofency_token("Alice", path=hooks_path)
    assert len(list_geofency_forwards(path=hooks_path)) == 1

    # Mock urllib.request.urlopen to capture forwarded requests.
    seen_calls: list[dict[str, object]] = []

    class _FakeResp:
        status = 200

        def __enter__(self) -> _FakeResp:
            return self

        def __exit__(self, *args: object) -> None:
            return None

    def _fake_urlopen(req: urllib.request.Request, timeout: float = 5.0) -> _FakeResp:
        seen_calls.append(
            {
                "url": req.full_url,
                "method": req.get_method(),
                "data": req.data,
                "content_type": req.get_header("Content-type"),
            }
        )
        return _FakeResp()

    class _FakeOpener:
        def open(self, req: urllib.request.Request, timeout: float = 5.0) -> _FakeResp:
            return _fake_urlopen(req, timeout=timeout)

    monkeypatch.setattr(urllib.request, "build_opener", lambda *handlers: _FakeOpener())

    app = create_app(db_path=db_path, webhooks_path=hooks_path)
    client = TestClient(app)

    # ?test=1 ping must NOT forward to Hubitat.
    r_test = client.post(
        "/api/webhooks/geofency?test=1",
        headers={"Authorization": f"Bearer {alice_tok}"},
        json={"entry": "1", "name": "Home"},
    )
    assert r_test.status_code == 200
    assert seen_calls == []

    # Real event forwards raw body (including GPS only in memory) while DB still discards GPS.
    raw_event = {"entry": "1", "name": "Home", "latitude": "37.7749", "longitude": "-122.4194"}
    r_real = client.post(
        "/api/webhooks/geofency",
        headers={"Authorization": f"Bearer {alice_tok}"},
        json=raw_event,
    )
    assert r_real.status_code == 200
    assert r_real.json()["forwarding"] == 1
    assert len(seen_calls) == 1
    assert seen_calls[0]["url"] == fwd_url
    assert seen_calls[0]["method"] == "POST"
    sent_data = seen_calls[0]["data"]
    assert isinstance(sent_data, bytes)
    assert json.loads(sent_data) == raw_event

    # Verify activity_log logged forward_ok without leaking secret token or GPS coords.
    engine = HouseholdEngine(db_path=db_path)
    events = engine.list_activity(entity_type="presence", limit=10)
    assert any(ev["action"] == "forward_ok" for ev in events)
    blob = json.dumps(events)
    assert secret_downstream not in blob
    assert "37.7749" not in blob

    # Forward failure still returns 200 to Geofency and logs redacted forward_error.
    def _failing_urlopen(req: urllib.request.Request, timeout: float = 5.0) -> _FakeResp:
        raise OSError(f"boom {fwd_url}")

    class _FailingOpener:
        def open(self, req: urllib.request.Request, timeout: float = 5.0) -> _FakeResp:
            return _failing_urlopen(req, timeout=timeout)

    monkeypatch.setattr(urllib.request, "build_opener", lambda *handlers: _FailingOpener())
    r_fail = client.post(
        "/api/webhooks/geofency",
        headers={"Authorization": f"Bearer {alice_tok}"},
        json={"entry": "0", "name": "Home"},
    )
    assert r_fail.status_code == 200
    events_after = engine.list_activity(entity_type="presence", limit=10)
    assert any(ev["action"] == "forward_error" for ev in events_after)
    assert secret_downstream not in json.dumps(events_after)

    # CLI forward list/remove smoke check.
    assert cli_main(["--db", str(db_path), "--json", "presence", "forward", "list"]) == 0
    cli_out = capsys.readouterr().out
    assert "hubitat" in cli_out
    assert secret_downstream not in cli_out
    assert remove_geofency_forward("Alice", name="hubitat", path=hooks_path) == 1
    assert list_geofency_forwards(path=hooks_path) == []

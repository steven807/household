"""Shared pytest configuration providing an isolated household_config.json for tests."""

from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path

_TEST_CONFIG_DIR: tempfile.TemporaryDirectory[str] | None = None


def pytest_configure() -> None:
    global _TEST_CONFIG_DIR
    if not os.environ.get("HOUSEHOLD_CONFIG_PATH"):
        _TEST_CONFIG_DIR = tempfile.TemporaryDirectory(prefix="hh-test-cfg-")
        cfg_path = Path(_TEST_CONFIG_DIR.name) / "household_config.json"
        cfg_path.write_text(
            json.dumps({"members": ["Alice", "Bob"], "admin": "Alice"}),
            encoding="utf-8",
        )
        os.environ["HOUSEHOLD_CONFIG_PATH"] = str(cfg_path)

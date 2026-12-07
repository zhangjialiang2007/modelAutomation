#!/usr/bin/env python3
"""Tests for camera lock + EXT freeze enforcement."""

from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "stage4_review"))

from camera_lock_state import (  # noqa: E402
    PLACEHOLDER_EXT,
    assert_knob_allowed,
    check_ext_frozen,
    is_camera_unlocked,
    write_lock,
)
from iteration_ledger import commit_iteration  # noqa: E402


def _ext_block(**overrides: object) -> str:
    ext = {**PLACEHOLDER_EXT, **overrides}
    parts = []
    for k, v in ext.items():
        if isinstance(v, str):
            parts.append(f"  {k}: '{v}'")
        else:
            parts.append(f"  {k}: {v}")
    return "const EXT = {\n" + ",\n".join(parts) + ",\n};\n"


def _case(tmp: str, factory: str) -> Path:
    ws = Path(tmp) / "workspace" / "demo"
    (ws / "src").mkdir(parents=True)
    (ws / "src" / "createThingModel.js").write_text(factory, encoding="utf-8")
    (ws / "object-sculpt-spec.json").write_text("{}", encoding="utf-8")
    write_lock(ws, unlocked=False, reason="test default lock")
    return ws


class CameraLockStateTest(unittest.TestCase):
    def test_default_locked_without_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp) / "ws"
            ws.mkdir()
            self.assertFalse(is_camera_unlocked(ws))

    def test_unlock_allows_massing_knob(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = _case(tmp, _ext_block())
            write_lock(ws, unlocked=True, reason="test unlock")
            assert_knob_allowed(ws, "mainWH")

    def test_locked_rejects_massing_knob(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = _case(tmp, _ext_block())
            with self.assertRaises(ValueError):
                assert_knob_allowed(ws, "mainWH")

    def test_ext_frozen_fails_tuned_ext(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = _case(tmp, _ext_block(mainW=32, mainH=46))
            result = check_ext_frozen(ws)
            self.assertFalse(result["pass"])
            self.assertTrue(result["locked"])

    def test_ext_frozen_passes_placeholder(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = _case(tmp, _ext_block())
            result = check_ext_frozen(ws)
            self.assertTrue(result["pass"])

    def test_ledger_blocks_mainwh_while_locked(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = _case(tmp, "v1\n")
            commit_iteration(workspace=ws, pass_id="blockout", score=0.60, knob="camera")
            with self.assertRaises(ValueError):
                commit_iteration(workspace=ws, pass_id="blockout", score=0.65, knob="mainWH")

    def test_ledger_allows_mainwh_after_unlock(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = _case(tmp, "v1\n")
            commit_iteration(workspace=ws, pass_id="blockout", score=0.60, knob="camera")
            write_lock(ws, unlocked=True, reason="test")
            result = commit_iteration(workspace=ws, pass_id="blockout", score=0.65, knob="mainWH")
            self.assertTrue(result["accepted"])


if __name__ == "__main__":
    unittest.main(verbosity=2)

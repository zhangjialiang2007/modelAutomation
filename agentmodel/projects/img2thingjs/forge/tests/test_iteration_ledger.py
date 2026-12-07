#!/usr/bin/env python3
"""Tests for the monotonic iteration ledger."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "stage4_review"))

from iteration_ledger import beats, commit_iteration, load_ledger, restore_best  # noqa: E402


def _unlock_camera(ws: Path) -> None:
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "stage4_review"))
    from camera_lock_state import write_lock  # noqa: WPS433

    write_lock(ws, unlocked=True, reason="test unlock")


def _case(tmp: str, factory: str = "EXT.mainW = 10;\n") -> Path:
    ws = Path(tmp) / "workspace" / "demo"
    (ws / "src").mkdir(parents=True)
    (ws / "src" / "createThingModel.js").write_text(factory, encoding="utf-8")
    (ws / "object-sculpt-spec.json").write_text("{}", encoding="utf-8")
    return ws


class IterationLedgerTest(unittest.TestCase):
    def test_beats_is_strict(self) -> None:
        self.assertTrue(beats(0.721, 0.72))
        self.assertFalse(beats(0.72, 0.72))
        self.assertFalse(beats(0.719, 0.72))

    def test_first_commit_is_baseline(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = _case(tmp, "v1\n")
            result = commit_iteration(
                workspace=ws, pass_id="blockout", score=0.62, knob="camera"
            )
            self.assertTrue(result["accepted"])
            self.assertEqual(result["bestVersion"], 1)
            self.assertEqual(result["bestScore"], 0.62)
            self.assertTrue((ws / "reviews" / "snapshots" / "blockout" / "v001-createThingModel.js").exists())

    def test_higher_score_is_kept(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = _case(tmp, "v1\n")
            commit_iteration(workspace=ws, pass_id="blockout", score=0.62, knob="camera")
            _unlock_camera(ws)
            (ws / "src" / "createThingModel.js").write_text("v2-better\n", encoding="utf-8")
            result = commit_iteration(
                workspace=ws, pass_id="blockout", score=0.71, knob="mainWH", summary="widen"
            )
            self.assertTrue(result["accepted"])
            self.assertEqual(result["bestVersion"], 2)
            self.assertEqual((ws / "src" / "createThingModel.js").read_text(encoding="utf-8"), "v2-better\n")

    def test_lower_score_restores_best_factory(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = _case(tmp, "v1-good\n")
            _unlock_camera(ws)
            commit_iteration(workspace=ws, pass_id="blockout", score=0.80, knob="mainWH")
            (ws / "src" / "createThingModel.js").write_text("v2-worse\n", encoding="utf-8")
            result = commit_iteration(
                workspace=ws, pass_id="blockout", score=0.74, knob="mainD"
            )
            self.assertFalse(result["accepted"])
            self.assertEqual(result["version"]["restoredTo"], 1)
            self.assertEqual((ws / "src" / "createThingModel.js").read_text(encoding="utf-8"), "v1-good\n")
            data = load_ledger(ws)
            versions = data["series"]["blockout"]["versions"]
            self.assertEqual(versions[-1]["status"], "rejected")
            self.assertEqual(data["series"]["blockout"]["bestVersion"], 1)

    def test_equal_score_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = _case(tmp, "v1\n")
            commit_iteration(workspace=ws, pass_id="blockout", score=0.70, knob="camera")
            _unlock_camera(ws)
            (ws / "src" / "createThingModel.js").write_text("v2-same\n", encoding="utf-8")
            result = commit_iteration(workspace=ws, pass_id="blockout", score=0.70, knob="mainWH")
            self.assertFalse(result["accepted"])
            self.assertEqual((ws / "src" / "createThingModel.js").read_text(encoding="utf-8"), "v1\n")

    def test_new_pass_starts_independent_baseline(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = _case(tmp, "blockout\n")
            _unlock_camera(ws)
            commit_iteration(workspace=ws, pass_id="blockout", score=0.87, knob="mainWH")
            (ws / "src" / "createThingModel.js").write_text("material\n", encoding="utf-8")
            result = commit_iteration(
                workspace=ws, pass_id="material-pass", score=0.82, knob="material"
            )
            self.assertTrue(result["accepted"])
            self.assertEqual(result["bestVersion"], 1)
            self.assertEqual(result["bestScore"], 0.82)

    def test_force_keep_records_weaker_version(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = _case(tmp, "v1\n")
            commit_iteration(workspace=ws, pass_id="blockout", score=0.80, knob="camera")
            (ws / "src" / "createThingModel.js").write_text("forced\n", encoding="utf-8")
            result = commit_iteration(
                workspace=ws, pass_id="blockout", score=0.70, knob="other", force_keep=True
            )
            self.assertTrue(result["accepted"])
            self.assertTrue(result["version"]["forced"])
            self.assertEqual((ws / "src" / "createThingModel.js").read_text(encoding="utf-8"), "forced\n")

    def test_restore_best_cli_helper(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = _case(tmp, "best\n")
            commit_iteration(workspace=ws, pass_id="blockout", score=0.66, knob="camera")
            (ws / "src" / "createThingModel.js").write_text("dirty\n", encoding="utf-8")
            out = restore_best(workspace=ws, pass_id="blockout")
            self.assertEqual(out["restoredTo"], 1)
            self.assertEqual((ws / "src" / "createThingModel.js").read_text(encoding="utf-8"), "best\n")

    def test_rejected_snapshot_is_kept_for_forensics(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = _case(tmp, "v1\n")
            commit_iteration(workspace=ws, pass_id="blockout", score=0.80, knob="camera")
            _unlock_camera(ws)
            (ws / "src" / "createThingModel.js").write_text("bad\n", encoding="utf-8")
            commit_iteration(workspace=ws, pass_id="blockout", score=0.50, knob="mainWH")
            rejected = ws / "reviews" / "snapshots" / "blockout" / "v002-rejected-createThingModel.js"
            self.assertTrue(rejected.exists())
            self.assertEqual(rejected.read_text(encoding="utf-8"), "bad\n")
            ledger = json.loads((ws / "reviews" / "iterations.json").read_text(encoding="utf-8"))
            self.assertEqual(ledger["series"]["blockout"]["bestScore"], 0.8)


if __name__ == "__main__":
    unittest.main(verbosity=2)

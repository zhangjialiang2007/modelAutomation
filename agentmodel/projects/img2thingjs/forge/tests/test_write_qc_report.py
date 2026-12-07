from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "stage4_review"))

from write_qc_report import derive_verdict, markdown_report, normalize_checklist  # noqa: E402


class WriteQcReportTest(unittest.TestCase):
    def test_normalize_checklist_wraps_items(self) -> None:
        items = normalize_checklist({"items": [{"id": "camera-first", "status": "ok", "evidence": "cmp"}]})
        self.assertEqual(items[0]["id"], "camera-first")
        self.assertEqual(items[0]["status"], "pass")

    def test_derive_hold_when_red_box_pending(self) -> None:
        verdict = derive_verdict(
            requested=None,
            camera={"pass": True},
            proportion={"pass": True},
            hygiene={"passed": True},
            ext_frozen={"pass": True},
            preview={"pass": True},
            checklist=[],
            red_box="pending",
        )
        self.assertEqual(verdict, "HOLD")

    def test_derive_fail_on_hygiene(self) -> None:
        verdict = derive_verdict(
            requested=None,
            camera={"pass": True},
            proportion={"pass": True},
            hygiene={"passed": False},
            ext_frozen={"pass": True},
            preview={"pass": True},
            checklist=[],
            red_box="ok",
        )
        self.assertEqual(verdict, "FAIL")

    def test_markdown_contains_verdict(self) -> None:
        md = markdown_report(
            {
                "caseName": "demo",
                "passId": "blockout",
                "createdAt": "2026-01-01T00:00:00+00:00",
                "verdict": "HOLD",
                "action": "request-input",
                "fidelity": 0.6,
                "aiVisionScore": 0.6,
                "redBox": "pending",
                "unlockNext": False,
                "gates": [{"gate": "preview-contract", "pass": True, "missing": []}],
                "checklist": [{"id": "case-isolation", "status": "pass", "evidence": "new ws", "notes": ""}],
                "evidence": {"reference": "r.png", "render": "a.png", "comparison": "c.png", "factory": "f.js"},
                "openIssues": ["wait red-box"],
                "summary": "hold for user",
            }
        )
        self.assertIn("结论：**HOLD**", md)
        self.assertIn("case-isolation", md)
        self.assertIn("wait red-box", md)

    def test_write_files(self) -> None:
        import write_qc_report as mod

        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp) / "case"
            (ws / "src").mkdir(parents=True)
            (ws / "renders").mkdir()
            (ws / "preview.html").write_text("导出 GLB 原图参考", encoding="utf-8")
            (ws / "src" / "exportGlb.js").write_text("//", encoding="utf-8")
            (ws / "src" / "stageWatch.js").write_text("//", encoding="utf-8")
            (ws / "reference.png").write_bytes(b"x")
            rc = mod.main(
                [
                    "--workspace",
                    str(ws),
                    "--pass-id",
                    "blockout",
                    "--verdict",
                    "HOLD",
                    "--red-box",
                    "pending",
                    "--summary",
                    "test hold",
                ]
            )
            self.assertEqual(rc, 0)
            latest = ws / "reviews" / "qc-blockout-latest.md"
            self.assertTrue(latest.exists())
            text = latest.read_text(encoding="utf-8")
            self.assertIn("**HOLD**", text)
            data = json.loads((ws / "reviews" / "qc-blockout-latest.json").read_text(encoding="utf-8"))
            self.assertEqual(data["verdict"], "HOLD")
            self.assertFalse(data["unlockNext"])

    def test_commit_iteration_rejects_and_restores(self) -> None:
        import write_qc_report as mod

        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp) / "case"
            (ws / "src").mkdir(parents=True)
            (ws / "preview.html").write_text("导出 GLB 原图参考", encoding="utf-8")
            (ws / "src" / "exportGlb.js").write_text("//", encoding="utf-8")
            (ws / "src" / "stageWatch.js").write_text("//", encoding="utf-8")
            (ws / "src" / "createThingModel.js").write_text("good\n", encoding="utf-8")
            first = mod.main(
                [
                    "--workspace", str(ws), "--pass-id", "blockout",
                    "--verdict", "HOLD", "--red-box", "pending",
                    "--fidelity", "0.80", "--ai-vision-score", "0.80",
                    "--commit-iteration", "--knob", "camera",
                ]
            )
            self.assertEqual(first, 0)
            from camera_lock_state import write_lock  # noqa: WPS433

            write_lock(ws, unlocked=True, reason="test")
            (ws / "src" / "createThingModel.js").write_text("worse\n", encoding="utf-8")
            second = mod.main(
                [
                    "--workspace", str(ws), "--pass-id", "blockout",
                    "--verdict", "HOLD", "--red-box", "pending",
                    "--fidelity", "0.70", "--ai-vision-score", "0.70",
                    "--commit-iteration", "--knob", "mainWH",
                    "--action", "refine-code",
                ]
            )
            self.assertEqual(second, 3)
            self.assertEqual((ws / "src" / "createThingModel.js").read_text(encoding="utf-8"), "good\n")
            data = json.loads((ws / "reviews" / "qc-blockout-latest.json").read_text(encoding="utf-8"))
            self.assertEqual(data["action"], "revert")
            self.assertEqual(data["iteration"]["status"], "rejected")


if __name__ == "__main__":
    unittest.main()

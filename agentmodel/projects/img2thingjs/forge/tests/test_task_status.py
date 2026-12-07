from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "stage4_review"))

from task_status import (  # noqa: E402
    default_label,
    load_status,
    status_path,
    sync_from_qc,
    write_task_status,
)


class TaskStatusTest(unittest.TestCase):
    def test_default_label_round_blockout(self) -> None:
        self.assertEqual(default_label(state="built", pass_id="blockout", round_num=1), "第1轮体块完成")
        self.assertEqual(default_label(state="modifying", pass_id="blockout", round_num=2), "第2轮体块修改中")
        self.assertEqual(default_label(state="reviewing", pass_id="blockout", round_num=2), "评审中")

    def test_write_and_dedupe(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp)
            write_task_status(workspace=ws, state="built", pass_id="blockout", round_num=1)
            write_task_status(workspace=ws, state="built", pass_id="blockout", round_num=1)
            data = load_status(ws)
            self.assertEqual(len(data["timeline"]), 1)

    def test_timeline_sequence(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp)
            write_task_status(workspace=ws, state="built", pass_id="blockout", round_num=1)
            write_task_status(workspace=ws, state="reviewing", pass_id="blockout")
            write_task_status(workspace=ws, state="review_failed", pass_id="blockout", score=0.62)
            write_task_status(workspace=ws, state="modifying", pass_id="blockout", round_num=2)
            data = load_status(ws)
            labels = [e["label"] for e in data["timeline"]]
            self.assertEqual(
                labels,
                ["第1轮体块完成", "评审中", "评审不通过", "第2轮体块修改中"],
            )
            self.assertEqual(data["current"]["state"], "modifying")

    def test_sync_from_qc_ledger_keep_under_hold_is_not_passed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp)
            sync_from_qc(
                workspace=ws,
                pass_id="blockout",
                verdict="HOLD",
                action="request-input",
                score=0.78,
                ledger_accepted=True,
                red_box="pending",
            )
            data = load_status(ws)
            self.assertEqual(data["current"]["state"], "reviewing")
            self.assertIn("红框", data["current"]["label"])

    def test_agent_messages_scroll_log(self) -> None:
        from task_status import write_agent_message

        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp)
            write_task_status(workspace=ws, state="modifying", pass_id="blockout", round_num=2)
            write_agent_message(
                workspace=ws,
                kind="diagnosis",
                title="上一轮问题复盘",
                body="根因：只拧 target\n测得：pad 偏小\n本轮：padW",
            )
            write_agent_message(workspace=ws, kind="action", body="padW 132→297")
            data = load_status(ws)
            self.assertEqual(len(data["messages"]), 2)
            self.assertEqual(data["messages"][0]["kind"], "diagnosis")
            self.assertIn("padW", data["messages"][0]["body"])
            self.assertEqual(data["messages"][1]["kind"], "action")

        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp)
            sync_from_qc(
                workspace=ws,
                pass_id="blockout",
                verdict="PASS",
                action="continue",
                score=0.92,
                ledger_accepted=True,
                red_box="ok",
            )
            data = load_status(ws)
            self.assertEqual(data["current"]["state"], "review_passed")
            self.assertEqual(data["current"]["score"], 0.92)

    def test_sync_from_qc_red_box_fail(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp)
            sync_from_qc(
                workspace=ws,
                pass_id="blockout",
                verdict="HOLD",
                action="refine-code",
                score=0.76,
                ledger_accepted=True,
                red_box="fail",
            )
            data = load_status(ws)
            self.assertEqual(data["current"]["state"], "review_failed")

    def test_status_path_in_workspace(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp)
            write_task_status(workspace=ws, state="reviewing", pass_id="blockout")
            path = status_path(ws)
            self.assertTrue(path.exists())
            payload = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(payload["schema"], "img2thingjs.task-status.v1")


if __name__ == "__main__":
    unittest.main()

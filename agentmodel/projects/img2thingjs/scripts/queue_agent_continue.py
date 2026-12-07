#!/usr/bin/env python3
"""Build the named-case continue prompt for editor handoff.

Used by editor/serve.py POST /api/agent-run.

Flow (manual):
  1. Write reviews/agent-run-request.json with the prompt
  2. Return prompt to the browser → user pastes into Cursor chat
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote


ROOT = Path(__file__).resolve().parents[1]


def _utc() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _slug(name: str) -> str:
    s = (name or "").strip()
    s = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "-", s)
    s = re.sub(r"\s+", "-", s)
    s = re.sub(r"-{2,}", "-", s).strip("-._").lower()
    return s[:64] or "untitled"


def build_continue_prompt(case: str, case_dir: Path) -> str:
    agent_md = case_dir / "AGENT_CONTINUE.md"
    handoff = case_dir / "reviews" / "editor-handoff.json"
    body = ""
    if agent_md.exists():
        raw = agent_md.read_text(encoding="utf-8")
        # Prefer the fenced instruction block between --- markers if present
        if "---" in raw:
            parts = raw.split("---")
            if len(parts) >= 3:
                body = parts[1].strip()
        if not body:
            body = raw.strip()
    if not body:
        body = (
            f"请读取并执行 `.cursor/skills/img2thingjs/SKILL.md`。\n"
            f"**命名个案继续：** `workspace/{case}`\n"
            f"体块外包络已冻结（`reviews/editor-handoff.json`）。从 **structural-pass** 起跑 "
            f"结构 → 造型 → 材质。禁止改整体 EXT 做比例微调；结构内凹/悬挑允许。"
            f"详见 `AGENT_CONTINUE.md`。"
        )
    # Keep clipboard / deeplink reasonably short
    if len(body) > 3500:
        body = (
            f"请读取并执行 `.cursor/skills/img2thingjs/SKILL.md`。\n\n"
            f"**命名个案继续：** `workspace/{case}`\n\n"
            f"请打开并严格执行 `workspace/{case}/AGENT_CONTINUE.md` 与 "
            f"`workspace/{case}/reviews/editor-handoff.json`：外包络冻结，"
            f"从 structural-pass → form-refinement → material-pass 继续；结构内凹允许。"
        )
    if handoff.exists():
        try:
            h = json.loads(handoff.read_text(encoding="utf-8"))
            if h.get("skipToPass"):
                body += f"\n\n（skipToPass={h.get('skipToPass')}）"
        except Exception:  # noqa: BLE001
            pass
    return body.strip() + "\n"


def prompt_deeplink(prompt: str) -> str:
    return "cursor://anysphere.cursor-deeplink/prompt?text=" + quote(prompt, safe="")


def web_prompt_link(prompt: str) -> str:
    return "https://cursor.com/link/prompt?text=" + quote(prompt, safe="")


def queue_agent_run(case: str) -> dict[str, Any]:
    """Build prompt for clipboard paste into Cursor chat (no SDK auto-run)."""
    case = _slug(case)
    case_dir = ROOT / "workspace" / case
    if not case_dir.is_dir():
        return {"ok": False, "error": f"workspace/{case} not found"}
    if not (case_dir / "preview.html").exists():
        return {"ok": False, "error": "preview.html missing — run handoff first"}

    prompt = build_continue_prompt(case, case_dir)
    reviews = case_dir / "reviews"
    reviews.mkdir(parents=True, exist_ok=True)
    req_path = reviews / "agent-run-request.json"

    payload = {
        "schema": "img2thingjs.agent-run.v1",
        "case": case,
        "createdAt": _utc(),
        "updatedAt": _utc(),
        "status": "copied",
        "mode": "clipboard",
        "phase": "paste-into-cursor-chat",
        "progress": 100,
        "log": [],
        "lastMessage": "已生成续做提示词 — 粘贴到 Cursor 对话框执行",
        "prompt": prompt,
        "deeplink": prompt_deeplink(prompt),
        "webLink": web_prompt_link(prompt),
        "agentContinue": "AGENT_CONTINUE.md",
        "note": "Copy prompt → paste into Cursor chat to continue the named case.",
        "error": None,
        "sdkStarted": False,
    }
    req_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    return {
        "ok": True,
        "case": case,
        "status": payload["status"],
        "mode": payload["mode"],
        "phase": payload["phase"],
        "progress": payload["progress"],
        "lastMessage": payload["lastMessage"],
        "deeplink": payload["deeplink"],
        "webLink": payload["webLink"],
        "prompt": prompt,
        "request": f"workspace/{case}/reviews/agent-run-request.json",
        "sdkStarted": False,
        "message": payload["note"],
        "error": None,
    }


def read_agent_run_status(case: str) -> dict[str, Any]:
    case = _slug(case)
    req_path = ROOT / "workspace" / case / "reviews" / "agent-run-request.json"
    if not req_path.exists():
        return {"ok": True, "case": case, "status": "idle"}
    try:
        data = json.loads(req_path.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": str(exc)}
    return {"ok": True, "case": case, **data}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--case", required=True)
    ap.add_argument("--status-only", action="store_true")
    ap.add_argument("--print-prompt", action="store_true")
    args = ap.parse_args()
    if args.status_only:
        print(json.dumps(read_agent_run_status(args.case), ensure_ascii=False, indent=2))
        return 0
    result = queue_agent_run(args.case)
    if args.print_prompt and result.get("prompt"):
        sys.stdout.write(str(result["prompt"]))
        return 0 if result.get("ok") else 1
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""sessionStart: if editor queued an agent-continue job, inject it into context."""

from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path


def main() -> None:
    try:
        json.load(sys.stdin)
    except Exception:
        pass

    root = Path(__file__).resolve().parents[2]
    pending = root / "editor" / "agent_inbox" / "pending.json"
    out: dict = {}
    if pending.exists():
        try:
            data = json.loads(pending.read_text(encoding="utf-8"))
            case = data.get("case")
            status = data.get("status")
            if case and status in ("queued", "running"):
                out["additional_context"] = (
                    f"用户在体块编辑器工作流页点击了「让 Agent 继续」。\n"
                    f"请立即读取并执行 workspace/{case}/AGENT_CONTINUE.md "
                    f"与 .cursor/skills/img2thingjs/SKILL.md。\n"
                    f"命名个案继续：workspace/{case}；体块已冻结；"
                    f"从 structural-pass → form-refinement → material-pass；"
                    f"外包络禁比例微调，结构内凹/悬挑允许。\n"
                    f"请求文件：workspace/{case}/reviews/agent-run-request.json"
                )
                data["status"] = "delivered"
                data["deliveredAt"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
                pending.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        except Exception:
            pass
    print(json.dumps(out))


if __name__ == "__main__":
    main()

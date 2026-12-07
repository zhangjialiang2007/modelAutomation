#!/usr/bin/env python3
"""Write workspace/<case>/task-status.json for preview task timeline HUD.

Agents call this at key moments during img2thingjs generation / review loops:

  python scripts/write_task_status.py --workspace workspace/<case> \\
    --pass-id blockout --round 1 --state built
  python scripts/write_task_status.py --workspace workspace/<case> --state reviewing
  python scripts/write_task_status.py --workspace workspace/<case> \\
    --pass-id blockout --round 1 --state review_failed --score 0.62

  # Scrollable agent messages in preview (diagnosis / action / note):
  python scripts/write_task_status.py --workspace workspace/<case> \\
    --message-kind diagnosis --message-title "上一轮问题复盘" \\
    --message "根因：…\\n测得：…\\n本轮：…"

States: building | built | modifying | reviewing | review_failed | review_passed
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "forge" / "stage4_review"))

from task_status import (  # noqa: E402
    VALID_STATES,
    status_path,
    write_agent_message,
    write_task_status,
)


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--workspace", type=Path, required=True)
    p.add_argument("--state", choices=sorted(VALID_STATES), default=None)
    p.add_argument("--pass-id", default=None)
    p.add_argument("--round", type=int, default=None)
    p.add_argument("--label", default=None, help="override auto label")
    p.add_argument("--score", type=float, default=None)
    p.add_argument("--note", default=None)
    p.add_argument("--no-dedupe", action="store_true")
    p.add_argument(
        "--message",
        default=None,
        help="append scrollable agent message body (preview 代理消息栏)",
    )
    p.add_argument(
        "--message-kind",
        choices=("diagnosis", "action", "note"),
        default="note",
    )
    p.add_argument("--message-title", default=None)
    p.add_argument("--json", action="store_true")
    args = p.parse_args(argv)

    if args.state is None and not args.message:
        p.error("need --state and/or --message")

    data = None
    if args.state is not None:
        data = write_task_status(
            workspace=args.workspace,
            state=args.state,
            pass_id=args.pass_id,
            round_num=args.round,
            label=args.label,
            score=args.score,
            note=args.note,
            dedupe=not args.no_dedupe,
        )
    if args.message:
        data = write_agent_message(
            workspace=args.workspace,
            body=args.message,
            kind=args.message_kind,
            title=args.message_title,
        )
    if args.json:
        print(json.dumps(data, indent=2, ensure_ascii=False))
    else:
        print(status_path(args.workspace))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

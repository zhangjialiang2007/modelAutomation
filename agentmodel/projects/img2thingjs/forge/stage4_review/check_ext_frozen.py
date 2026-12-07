#!/usr/bin/env python3
"""Lint: reject tuned EXT while blockout camera is locked.

Usage:
  python forge/stage4_review/check_ext_frozen.py --workspace workspace/<case>
  python forge/stage4_review/check_ext_frozen.py --workspace workspace/<case> --factory path/to/createThingModel.js
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from camera_lock_state import check_ext_frozen  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--workspace", type=Path, required=True)
    p.add_argument("--factory", type=Path, default=None)
    p.add_argument("--json", action="store_true")
    args = p.parse_args(argv)

    result = check_ext_frozen(args.workspace, args.factory)
    if args.json:
        print(json.dumps(result, indent=2, ensure_ascii=False))
    else:
        label = "PASS" if result["pass"] else "FAIL"
        print(f"{label} ext-frozen (locked={result['locked']})")
        for r in result["reasons"]:
            print(f"  - {r}")
        if not result["pass"] and result.get("advice"):
            print(f"  advice: {result['advice']}")
    return 0 if result["pass"] else 1


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""One-shot: move flat workspace/<case>/ into workspace/admin/<case>/.

Creates workspace/admin/ and workspace/test/. Idempotent — skips cases already
under admin/ or test/, and never touches those user folders themselves.

Usage (from projects/img2thingjs):
  python scripts/migrate_workspace_to_admin.py
"""

from __future__ import annotations

import argparse
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WS = ROOT / "workspace"
RESERVED = {"admin", "test"}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "--dry-run",
        action="store_true",
        help="print moves without changing disk",
    )
    args = ap.parse_args()

    WS.mkdir(parents=True, exist_ok=True)
    admin = WS / "admin"
    test = WS / "test"
    if not args.dry_run:
        admin.mkdir(parents=True, exist_ok=True)
        test.mkdir(parents=True, exist_ok=True)

    moved = 0
    skipped = 0
    if not WS.is_dir():
        print(f"ERROR: missing {WS}", file=sys.stderr)
        return 1

    for child in sorted(WS.iterdir()):
        if not child.is_dir():
            continue
        name = child.name
        if name in RESERVED:
            skipped += 1
            print(f"skip user dir: {name}/")
            continue
        dest = admin / name
        if dest.exists():
            skipped += 1
            print(f"skip (already in admin): {name}/")
            continue
        print(f"move: workspace/{name}/ → workspace/admin/{name}/")
        if not args.dry_run:
            shutil.move(str(child), str(dest))
        moved += 1

    print("")
    print(f"done. moved={moved} skipped={skipped} dry_run={args.dry_run}")
    print(f"admin: {admin}  test: {test}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

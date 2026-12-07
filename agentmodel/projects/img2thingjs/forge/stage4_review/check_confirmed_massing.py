#!/usr/bin/env python3
"""Validate reviews/confirmed-massing.json (human massing handshake)."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

SCHEMA = "img2thingjs.confirmed-massing.v1"
ALLOWED = frozenset({"site-pad", "mass-main", "mass-pavilion"})


def validate_payload(data: dict[str, Any], *, require_confirmed: bool = True) -> list[str]:
    errors: list[str] = []
    if not isinstance(data, dict):
        return ["payload must be an object"]
    schema = data.get("schema")
    if schema and schema not in (SCHEMA, "img2thingjs.massing-draft.v1"):
        errors.append(f"unexpected schema {schema!r}")
    if require_confirmed and not data.get("confirmedAt"):
        errors.append("confirmedAt required")
    boxes = data.get("boxes")
    if not isinstance(boxes, list) or not boxes:
        errors.append("boxes must be a non-empty array")
        return errors
    ids: set[str] = set()
    for i, box in enumerate(boxes):
        if not isinstance(box, dict):
            errors.append(f"boxes[{i}] must be object")
            continue
        bid = str(box.get("id") or "").strip()
        if bid not in ALLOWED:
            errors.append(f"boxes[{i}].id invalid: {bid!r}")
            continue
        if bid in ids:
            errors.append(f"duplicate id {bid}")
        ids.add(bid)
        for key in ("w", "h", "d"):
            try:
                if float(box[key]) <= 0:
                    errors.append(f"boxes[{i}].{key} must be > 0")
            except (KeyError, TypeError, ValueError):
                errors.append(f"boxes[{i}].{key} missing/invalid")
        for key in ("cx", "cy", "cz"):
            try:
                float(box[key])
            except (KeyError, TypeError, ValueError):
                errors.append(f"boxes[{i}].{key} missing/invalid")
    if "site-pad" not in ids:
        errors.append("site-pad required")
    primaries = [x for x in ids if x.startswith("mass-")]
    if require_confirmed and not primaries:
        errors.append("at least one mass-* primary required")
    pad = data.get("pad")
    if pad is not None and not isinstance(pad, dict):
        errors.append("pad must be object when present")
    ext = data.get("ext")
    if ext is not None and not isinstance(ext, dict):
        errors.append("ext must be object when present")
    return errors


def check_workspace(workspace: Path) -> dict[str, Any]:
    path = workspace.expanduser().resolve() / "reviews" / "confirmed-massing.json"
    if not path.exists():
        return {
            "pass": False,
            "path": str(path),
            "errors": ["confirmed-massing.json missing"],
        }
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    errors = validate_payload(data, require_confirmed=True)
    return {
        "pass": not errors,
        "path": str(path),
        "errors": errors,
        "primaryCount": len(
            [b for b in (data.get("boxes") or []) if str(b.get("id", "")).startswith("mass-")]
        ),
        "ids": [b.get("id") for b in (data.get("boxes") or []) if isinstance(b, dict)],
    }


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--workspace", type=Path, required=True)
    p.add_argument("--json", action="store_true")
    args = p.parse_args(argv)
    result = check_workspace(args.workspace)
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        status = "PASS" if result["pass"] else "FAIL"
        print(f"{status} confirmed-massing")
        for err in result.get("errors") or []:
            print(f"  - {err}")
        if result["pass"]:
            print(f"  ids: {result.get('ids')}")
    return 0 if result["pass"] else 1


if __name__ == "__main__":
    raise SystemExit(main())

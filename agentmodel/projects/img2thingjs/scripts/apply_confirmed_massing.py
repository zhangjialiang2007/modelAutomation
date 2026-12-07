#!/usr/bin/env python3
"""Apply reviews/confirmed-massing.json into createThingModel.js EXT/PAD/MASS_BUILD.

Usage:
  python scripts/apply_confirmed_massing.py --workspace workspace/<case> [--bump]
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "forge" / "stage4_review"))
from check_confirmed_massing import check_workspace, validate_payload  # noqa: E402


def _fmt_num(v: Any) -> str:
    f = float(v)
    if abs(f - int(f)) < 1e-9:
        return str(int(f))
    return f"{f:.4f}".rstrip("0").rstrip(".")


def derive_from_boxes(data: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any], str]:
    boxes = {str(b["id"]): b for b in data.get("boxes") or [] if isinstance(b, dict)}
    pad_box = boxes.get("site-pad")
    main = boxes.get("mass-main")
    pav = boxes.get("mass-pavilion")

    pad = data.get("pad") if isinstance(data.get("pad"), dict) else {}
    if pad_box:
        pad = {
            "padW": float(pad_box["w"]),
            "padH": float(pad_box["h"]),
            "padD": float(pad_box["d"]),
            "padCx": float(pad_box["cx"]),
            "padCz": float(pad_box["cz"]),
        }

    ext = data.get("ext") if isinstance(data.get("ext"), dict) else {}
    joint = str(data.get("jointKind") or ext.get("jointKind") or "side-l")
    if main:
        ext = {
            "jointKind": joint,
            "mainW": float(main["w"]),
            "mainH": float(main["h"]),
            "mainD": float(main["d"]),
            "pavW": float(pav["w"]) if pav else float(ext.get("pavW") or 12),
            "pavH": float(pav["h"]) if pav else float(ext.get("pavH") or 6),
            "pavD": float(pav["d"]) if pav else float(ext.get("pavD") or 10),
            "pavFrontProud": float(ext.get("pavFrontProud") or 1),
            "towerCx": float(main["cx"]),
            "towerCz": float(main["cz"]),
        }
        if pav:
            main_front = ext["towerCz"] + ext["mainD"] * 0.5
            pav_front = float(pav["cz"]) + ext["pavD"] * 0.5
            ext["pavFrontProud"] = max(0.0, round(pav_front - main_front, 4))
    elif not ext:
        ext = {
            "jointKind": joint,
            "mainW": 24,
            "mainH": 36,
            "mainD": 12,
            "pavW": 12,
            "pavH": 6,
            "pavD": 10,
            "pavFrontProud": 1,
            "towerCx": 0,
            "towerCz": 0,
        }

    if main and pav:
        mass_build = "pad+main+pav"
    elif main:
        mass_build = "pad+main"
    else:
        mass_build = "pad"
    return pad, ext, mass_build


def _replace_object_block(text: str, const_name: str, body_lines: list[str]) -> str:
    """Replace `const NAME = { ... };` (brace-balanced) with new body."""
    pattern = re.compile(rf"(const\s+{re.escape(const_name)}\s*=\s*)\{{", re.MULTILINE)
    m = pattern.search(text)
    if not m:
        raise ValueError(f"const {const_name} = {{...}} not found in factory")
    start_brace = m.end() - 1
    depth = 0
    i = start_brace
    while i < len(text):
        ch = text[i]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                end = i + 1
                # include trailing semicolon if present
                if end < len(text) and text[end] == ";":
                    end += 1
                new_block = m.group(1) + "{\n" + "\n".join(body_lines) + "\n};"
                return text[: m.start()] + new_block + text[end:]
        i += 1
    raise ValueError(f"unbalanced braces for const {const_name}")


def _replace_mass_build(text: str, value: str) -> str:
    pat = re.compile(
        r"(const\s+MASS_BUILD\s*=\s*)(['\"])([^'\"]*)\2(\s*;)",
        re.MULTILINE,
    )
    if not pat.search(text):
        raise ValueError("const MASS_BUILD = '...' not found in factory")
    return pat.sub(rf"\1'{value}'\4", text, count=1)


def render_ext_lines(ext: dict[str, Any]) -> list[str]:
    order = [
        "jointKind",
        "mainW",
        "mainH",
        "mainD",
        "pavW",
        "pavH",
        "pavD",
        "pavFrontProud",
        "towerCx",
        "towerCz",
    ]
    lines = []
    for key in order:
        val = ext[key]
        if key == "jointKind":
            lines.append(f"  {key}: '{val}',")
        else:
            lines.append(f"  {key}: {_fmt_num(val)},")
    return lines


def render_pad_lines(pad: dict[str, Any]) -> list[str]:
    return [
        f"  padW: {_fmt_num(pad['padW'])},",
        f"  padD: {_fmt_num(pad['padD'])},",
        f"  padH: {_fmt_num(pad['padH'])},",
        f"  padCx: {_fmt_num(pad['padCx'])},",
        f"  padCz: {_fmt_num(pad['padCz'])},",
    ]


def apply_to_factory(factory: Path, data: dict[str, Any]) -> dict[str, Any]:
    pad, ext, mass_build = derive_from_boxes(data)
    text = factory.read_text(encoding="utf-8")
    text = _replace_object_block(text, "EXT", render_ext_lines(ext))
    # PAD may be named PAD
    if re.search(r"const\s+PAD\s*=\s*\{", text):
        text = _replace_object_block(text, "PAD", render_pad_lines(pad))
    text = _replace_mass_build(text, mass_build)
    # Ensure pavilionAnchor uses EXT (no-op if already); stamp human header note
    if "HUMAN_MASSING_CONFIRMED" not in text:
        text = text.replace(
            "/**\n * img2thingjs factory",
            "/**\n * HUMAN_MASSING_CONFIRMED — EXT/PAD from reviews/confirmed-massing.json\n"
            " * img2thingjs factory",
            1,
        )
    factory.write_text(text, encoding="utf-8")
    return {"pad": pad, "ext": ext, "MASS_BUILD": mass_build}


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--workspace", type=Path, required=True)
    p.add_argument("--bump", action="store_true", help="bump pipeline-status after apply")
    p.add_argument("--json", action="store_true")
    args = p.parse_args(argv)

    ws = args.workspace.expanduser().resolve()
    gate = check_workspace(ws)
    if not gate["pass"]:
        print(json.dumps({"ok": False, "gate": gate}, ensure_ascii=False, indent=2), file=sys.stderr)
        return 1

    path = ws / "reviews" / "confirmed-massing.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    errors = validate_payload(data, require_confirmed=True)
    if errors:
        print(json.dumps({"ok": False, "errors": errors}, ensure_ascii=False), file=sys.stderr)
        return 1

    factory = ws / "src" / "createThingModel.js"
    if not factory.exists():
        print(f"factory missing: {factory}", file=sys.stderr)
        return 1

    applied = apply_to_factory(factory, data)

    # Task message
    try:
        subprocess.run(
            [
                sys.executable,
                str(ROOT / "scripts" / "write_task_status.py"),
                "--workspace",
                str(ws),
                "--pass-id",
                "blockout",
                "--state",
                "built",
                "--message-kind",
                "action",
                "--message-title",
                "人机确认体块",
                "--message",
                f"已回写 EXT/PAD；MASS_BUILD={applied['MASS_BUILD']}；来自 confirmed-massing.json",
            ],
            check=False,
            cwd=str(ROOT),
        )
    except Exception:  # noqa: BLE001
        pass

    if args.bump:
        spec = ws / "object-sculpt-spec.json"
        cmd = [sys.executable, str(ROOT / "scripts" / "write_pipeline_status.py")]
        if spec.exists():
            cmd.append(str(spec))
        else:
            cmd.extend(["--workspace", str(ws)])
        cmd.extend(["--bump", "--preview-pass", "blockout", "--task-state", "built"])
        subprocess.run(cmd, check=False, cwd=str(ROOT))

    out = {"ok": True, "factory": str(factory), **applied}
    if args.json:
        print(json.dumps(out, ensure_ascii=False, indent=2))
    else:
        print(f"applied → {factory}")
        print(f"  MASS_BUILD={applied['MASS_BUILD']}")
        print(f"  EXT main {applied['ext'].get('mainW')}×{applied['ext'].get('mainH')}×{applied['ext'].get('mainD')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

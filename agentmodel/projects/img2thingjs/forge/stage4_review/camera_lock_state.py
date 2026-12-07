"""Camera lock — block massing EXT edits until blockout camera line passes.

State file: ``workspace/<case>/reviews/camera-lock.json``

Default (missing file): **locked**. Unlock only via QC archive with camera gate
PASS/OVERRIDE + human red-box ok, or explicit ``--unlock`` CLI.
"""

from __future__ import annotations

import json
import re
import time
from pathlib import Path
from typing import Any

SCHEMA = "img2thingjs.camera-lock.v1"
LOCK_NAME = "camera-lock.json"

# Step A placeholder extents — only these values are allowed while locked.
PLACEHOLDER_EXT: dict[str, int | float | str] = {
    "jointKind": "none",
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

MASSING_KNOBS = frozenset({"mainWH", "mainD", "annex", "outline", "detail"})

_EXT_BLOCK = re.compile(r"const\s+EXT\s*=\s*\{([\s\S]*?)\n\};", re.MULTILINE)
_EXT_FIELD = re.compile(r"\b([a-zA-Z_]\w*)\s*:\s*([^,\n}]+)")


def lock_path(workspace: Path) -> Path:
    return workspace.expanduser().resolve() / "reviews" / LOCK_NAME


def load_lock(workspace: Path) -> dict[str, Any]:
    path = lock_path(workspace)
    if not path.exists():
        return {
            "schema": SCHEMA,
            "unlocked": False,
            "reason": "default-locked (no camera-lock.json yet)",
            "updatedAt": None,
        }
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError(f"camera lock is not an object: {path}")
    data.setdefault("schema", SCHEMA)
    data.setdefault("unlocked", False)
    return data


def is_camera_unlocked(workspace: Path) -> bool:
    return bool(load_lock(workspace).get("unlocked"))


def write_lock(
    workspace: Path,
    *,
    unlocked: bool,
    reason: str,
    qc_ref: str | None = None,
    side: int | None = None,
) -> dict[str, Any]:
    ws = workspace.expanduser().resolve()
    reviews = ws / "reviews"
    reviews.mkdir(parents=True, exist_ok=True)
    data: dict[str, Any] = {
        "schema": SCHEMA,
        "unlocked": bool(unlocked),
        "reason": reason,
        "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%S"),
    }
    if qc_ref:
        data["qcRef"] = qc_ref
    if side is not None:
        data["side"] = int(side)
    path = lock_path(ws)
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return data


def assert_knob_allowed(workspace: Path, knob: str, *, force: bool = False) -> None:
    """Raise ValueError when a massing knob is used while camera is locked."""
    if force or knob not in MASSING_KNOBS:
        return
    if is_camera_unlocked(workspace):
        return
    state = load_lock(workspace)
    raise ValueError(
        f"camera locked — knob {knob!r} forbidden until blockout camera line passes "
        f"(reason: {state.get('reason')}). "
        "Tune REF_CAM only; archive QC with --knob camera after cmp OK, or "
        "python forge/stage4_review/camera_lock_state.py --workspace <case> --unlock "
        "(human override only)."
    )


def _parse_ext_value(raw: str) -> int | float | str:
    text = raw.strip().rstrip(",")
    if text.startswith(("'", '"')):
        return text.strip("'\"")
    try:
        if "." in text:
            return float(text)
        return int(text)
    except ValueError:
        return text


def parse_factory_ext(factory: Path | str) -> dict[str, int | float | str]:
    text = Path(factory).read_text(encoding="utf-8") if isinstance(factory, Path) else factory
    m = _EXT_BLOCK.search(text)
    if not m:
        return {}
    out: dict[str, int | float | str] = {}
    for key, raw in _EXT_FIELD.findall(m.group(1)):
        if key in PLACEHOLDER_EXT:
            out[key] = _parse_ext_value(raw)
    return out


def ext_is_placeholder(ext: dict[str, int | float | str]) -> bool:
    if not ext:
        return True
    for key, expected in PLACEHOLDER_EXT.items():
        if key not in ext:
            continue
        got = ext[key]
        if isinstance(expected, float) and isinstance(got, (int, float)):
            if abs(float(got) - float(expected)) > 1e-6:
                return False
        elif got != expected:
            return False
    return True


def check_ext_frozen(workspace: Path, factory: Path | None = None) -> dict[str, Any]:
    """Return {pass, locked, ext, reasons, advice}."""
    ws = workspace.expanduser().resolve()
    fac = factory or (ws / "src" / "createThingModel.js")
    locked = not is_camera_unlocked(ws)
    ext = parse_factory_ext(fac) if fac.exists() else {}
    reasons: list[str] = []
    if not locked:
        return {"pass": True, "locked": False, "ext": ext, "reasons": [], "advice": ""}
    if fac.exists() and ext and not ext_is_placeholder(ext):
        reasons.append(
            "EXT deviates from PLACEHOLDER_EXT while camera locked "
            f"(expected {PLACEHOLDER_EXT}, got {ext})"
        )
    text = fac.read_text(encoding="utf-8", errors="ignore") if fac.exists() else ""
    if re.search(r"MASSING_PHASE\s*=\s*['\"]detail['\"]", text):
        reasons.append("MASSING_PHASE='detail' while camera locked")
    advice = (
        "Camera-only: edit REF_CAM / target / towerCx for composition. "
        "Restore PLACEHOLDER_EXT until reviews/camera-lock.json unlocked=true."
    )
    return {
        "pass": not reasons,
        "locked": True,
        "ext": ext,
        "reasons": reasons,
        "advice": advice,
        "placeholder": PLACEHOLDER_EXT,
    }


def sync_pipeline_camera_locked(workspace: Path) -> bool:
    """Return cameraLocked flag for pipeline-status.json."""
    return not is_camera_unlocked(workspace)


def main(argv: list[str] | None = None) -> int:
    import argparse

    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--workspace", type=Path, required=True)
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument("--status", action="store_true", help="print lock JSON")
    g.add_argument("--lock", action="store_true", help="re-lock (camera restart)")
    g.add_argument("--unlock", action="store_true", help="human override unlock")
    g.add_argument("--check-ext", action="store_true", help="lint factory EXT vs lock")
    p.add_argument("--reason", default="", help="note for lock/unlock")
    p.add_argument("--json", action="store_true")
    args = p.parse_args(argv)

    ws = args.workspace.expanduser().resolve()
    if args.status:
        data = load_lock(ws)
        if args.json:
            print(json.dumps(data, indent=2, ensure_ascii=False))
        else:
            print(json.dumps(data, indent=2, ensure_ascii=False))
        return 0
    if args.lock:
        data = write_lock(
            ws,
            unlocked=False,
            reason=args.reason or "manual re-lock (camera restart)",
        )
        if args.json:
            print(json.dumps(data, indent=2, ensure_ascii=False))
        return 0
    if args.unlock:
        data = write_lock(
            ws,
            unlocked=True,
            reason=args.reason or "manual unlock (human override)",
        )
        if args.json:
            print(json.dumps(data, indent=2, ensure_ascii=False))
        return 0
    if args.check_ext:
        result = check_ext_frozen(ws)
        if args.json:
            print(json.dumps(result, indent=2, ensure_ascii=False))
        else:
            status = "PASS" if result["pass"] else "FAIL"
            print(status, "ext-frozen")
            for r in result["reasons"]:
                print(f"  - {r}")
            if result.get("advice"):
                print(f"  advice: {result['advice']}")
        return 0 if result["pass"] else 1
    return 2


if __name__ == "__main__":
    raise SystemExit(main())

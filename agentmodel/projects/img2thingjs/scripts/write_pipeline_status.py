#!/usr/bin/env python3
"""Write workspace/<case>/pipeline-status.json for staged preview auto-refresh."""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parents[1]


def _load_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def _factory_revision(workspace: Path) -> int:
    factory = workspace / "src" / "createThingModel.js"
    if not factory.exists():
        return 0
    return int(factory.stat().st_mtime)


def _parse_completed(raw: str | None) -> list[str] | None:
    if raw is None:
        return None
    parts = [p.strip() for p in raw.split(",") if p.strip()]
    # preserve order, drop dupes
    seen: set[str] = set()
    out: list[str] = []
    for p in parts:
        if p not in seen:
            seen.add(p)
            out.append(p)
    return out


def build_status(
    *,
    workspace: Path,
    spec: dict[str, Any] | None,
    bump: bool,
    preview_pass: str | None,
    current_pass: str | None = None,
    completed_passes: list[str] | None = None,
) -> dict[str, Any]:
    pipeline = (spec or {}).get("sculptPipeline") if isinstance(spec, dict) else None
    if not isinstance(pipeline, dict):
        pipeline = {}

    pass_order = pipeline.get("passOrder")
    if not isinstance(pass_order, list) or not pass_order:
        build_passes = (spec or {}).get("buildPasses") if isinstance(spec, dict) else None
        if isinstance(build_passes, list) and build_passes:
            pass_order = [p["id"] for p in build_passes if isinstance(p, dict) and p.get("id")]
        else:
            pass_order = [
                "blockout",
                "structural-pass",
                "form-refinement",
                "material-pass",
                "surface-pass",
                "lighting-pass",
                "interaction-pass",
                "optimization-pass",
            ]

    out_path = workspace / "pipeline-status.json"
    prev: dict[str, Any] = {}
    if out_path.exists():
        try:
            prev = _load_json(out_path)
        except Exception:
            prev = {}

    if isinstance(prev.get("passOrder"), list) and prev["passOrder"]:
        pass_order = prev["passOrder"]

    if current_pass:
        current = str(current_pass)
    else:
        current = str(
            pipeline.get("currentPass")
            or prev.get("currentPass")
            or "blockout"
        )

    if completed_passes is not None:
        completed = list(completed_passes)
    else:
        from_spec = pipeline.get("completedPasses")
        from_prev = prev.get("completedPasses")
        if isinstance(from_spec, list):
            completed = list(from_spec)
        elif isinstance(from_prev, list):
            completed = list(from_prev)
        else:
            completed = []

    last = str(
        completed[-1]
        if completed
        else (pipeline.get("lastCompletedPass") or prev.get("lastCompletedPass") or "")
    )

    version = int(prev.get("version") or 0)
    if bump:
        version += 1
    elif version <= 0:
        version = 1

    preview = preview_pass or current
    if preview == "complete":
        preview = last or (pass_order[-1] if pass_order else "blockout")

    camera_locked = True
    lock_file = workspace / "reviews" / "camera-lock.json"
    if lock_file.exists():
        try:
            lock_data = _load_json(lock_file)
            camera_locked = not bool(lock_data.get("unlocked"))
        except Exception:
            camera_locked = True

    return {
        "version": version,
        "factoryRevision": _factory_revision(workspace),
        "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "passOrder": pass_order,
        "currentPass": current,
        "completedPasses": completed,
        "lastCompletedPass": last,
        "previewPass": preview,
        "cameraLocked": camera_locked,
        "note": "Preview polls this file and auto-refreshes when version/pass changes.",
    }


def resolve_workspace(spec_path: Path | None, workspace: Path | None) -> Path:
    if workspace:
        return workspace.expanduser().resolve()
    if spec_path is None:
        raise SystemExit("provide --workspace or a spec path")
    spec_path = spec_path.expanduser().resolve()
    # Prefer sibling workspace when spec lives under workspace/<case>/
    if spec_path.parent.name != "workspace" and (spec_path.parent / "preview.html").exists():
        return spec_path.parent
    # Spec at repo root / intake → require --workspace
    raise SystemExit(f"cannot infer workspace from {spec_path}; pass --workspace")


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("spec", nargs="?", type=Path, help="object-sculpt-spec.json (optional if --workspace)")
    p.add_argument("--workspace", type=Path, help="workspace/<case> directory")
    p.add_argument("--bump", action="store_true", help="increment version (trigger preview reload)")
    p.add_argument("--preview-pass", type=str, default=None)
    p.add_argument("--current-pass", type=str, default=None, help="set currentPass explicitly")
    p.add_argument(
        "--completed-passes",
        type=str,
        default=None,
        help="comma-separated completed pass ids, e.g. blockout,structural-pass",
    )
    p.add_argument("--task-state", choices=sorted(
        ["building", "built", "modifying", "camera_aligning", "reviewing", "review_failed", "review_passed"]
    ), default=None)
    p.add_argument("--task-round", type=int, default=None)
    p.add_argument("--json", action="store_true")
    args = p.parse_args(argv)

    spec_path = args.spec.expanduser().resolve() if args.spec else None
    workspace = resolve_workspace(spec_path, args.workspace)
    spec = _load_json(spec_path) if spec_path and spec_path.exists() else None
    if spec is None:
        local_spec = workspace / "object-sculpt-spec.json"
        if local_spec.exists():
            spec = _load_json(local_spec)

    status = build_status(
        workspace=workspace,
        spec=spec,
        bump=args.bump,
        preview_pass=args.preview_pass,
        current_pass=args.current_pass,
        completed_passes=_parse_completed(args.completed_passes),
    )
    out = workspace / "pipeline-status.json"
    out.write_text(json.dumps(status, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    if args.task_state:
        import sys

        sys.path.insert(0, str(ROOT / "forge" / "stage4_review"))
        from task_status import write_task_status  # noqa: WPS433

        preview = status.get("previewPass") or status.get("currentPass") or "blockout"
        write_task_status(
            workspace=workspace,
            state=args.task_state,
            pass_id=preview,
            round_num=args.task_round,
        )
    if args.json:
        print(json.dumps(status, indent=2, ensure_ascii=False))
    else:
        print(out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

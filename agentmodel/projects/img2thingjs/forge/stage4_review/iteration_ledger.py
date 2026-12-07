#!/usr/bin/env python3
"""Monotonic iteration ledger — every scored version must beat the last accepted.

Hard gate for img2thingjs refine loops:

- Every capture that is scored is recorded (accepted or rejected).
- A new version is kept only when ``score_n > score_{best accepted}`` (same series).
- Equal or lower score ⇒ REJECT, restore ``createThingModel.js`` (and spec if snapshotted)
  from the last accepted snapshot, and do not bump ``bestVersion``.

Series defaults to ``passId``. A new pass / ``--series`` starts a new baseline so clay
scores are not mixed with material scores. Camera thrash before the first scored
capture is WIP and should not be committed until viewpoint is honest enough to be V1.

Usage:
  python forge/stage4_review/iteration_ledger.py commit \\
    --workspace workspace/<case> --pass-id blockout --score 0.72 --knob mainWH
  python forge/stage4_review/iteration_ledger.py status --workspace workspace/<case>
  python forge/stage4_review/iteration_ledger.py restore --workspace workspace/<case> --pass-id blockout
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from camera_lock_state import assert_knob_allowed  # noqa: E402

SCHEMA = "img2thingjs.iteration-ledger.v1"
LEDGER_NAME = "iterations.json"
SCORE_DECIMALS = 3
VALID_KNOBS = (
    "camera",
    "mainWH",
    "mainD",
    "annex",
    "outline",
    "detail",
    "material",
    "hygiene",
    "other",
)
SNAPSHOT_FILES = (
    ("factory", Path("src") / "createThingModel.js"),
    ("spec", Path("object-sculpt-spec.json")),
)


def round_score(value: float) -> float:
    return round(float(value), SCORE_DECIMALS)


def beats(new_score: float, bar_score: float) -> bool:
    """Strict improvement after rounding. Equal scores are not an upgrade."""
    return round_score(new_score) > round_score(bar_score)


def ledger_path(workspace: Path) -> Path:
    return workspace.expanduser().resolve() / "reviews" / LEDGER_NAME


def snapshot_dir(workspace: Path, series: str) -> Path:
    safe = "".join(ch if ch.isalnum() or ch in "-_" else "-" for ch in series)
    return workspace.expanduser().resolve() / "reviews" / "snapshots" / safe


def empty_ledger(case_name: str) -> dict[str, Any]:
    return {
        "schema": SCHEMA,
        "caseName": case_name,
        "updatedAt": None,
        "series": {},
    }


def load_ledger(workspace: Path) -> dict[str, Any]:
    path = ledger_path(workspace)
    if not path.exists():
        return empty_ledger(workspace.expanduser().resolve().name)
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError(f"ledger is not an object: {path}")
    data.setdefault("schema", SCHEMA)
    data.setdefault("caseName", workspace.expanduser().resolve().name)
    data.setdefault("series", {})
    return data


def save_ledger(workspace: Path, data: dict[str, Any]) -> Path:
    reviews = workspace.expanduser().resolve() / "reviews"
    reviews.mkdir(parents=True, exist_ok=True)
    data["updatedAt"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    path = ledger_path(workspace)
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return path


def series_state(data: dict[str, Any], series: str) -> dict[str, Any]:
    block = data.setdefault("series", {}).setdefault(
        series,
        {"bestVersion": None, "bestScore": None, "versions": []},
    )
    block.setdefault("versions", [])
    return block


def latest_accepted(block: dict[str, Any]) -> dict[str, Any] | None:
    accepted = [v for v in block.get("versions") or [] if v.get("status") == "accepted"]
    return accepted[-1] if accepted else None


def copy_tracked(workspace: Path, dest_dir: Path, stem: str) -> dict[str, str]:
    dest_dir.mkdir(parents=True, exist_ok=True)
    written: dict[str, str] = {}
    ws = workspace.expanduser().resolve()
    for key, rel in SNAPSHOT_FILES:
        src = ws / rel
        if not src.exists():
            continue
        dest = dest_dir / f"{stem}-{src.name}"
        shutil.copy2(src, dest)
        written[key] = str(dest.relative_to(ws)).replace("\\", "/")
    return written


def restore_tracked(workspace: Path, snapshot: dict[str, Any] | None) -> list[str]:
    if not snapshot:
        raise FileNotFoundError("no snapshot to restore")
    ws = workspace.expanduser().resolve()
    restored: list[str] = []
    for key, rel in SNAPSHOT_FILES:
        rel_s = snapshot.get(key)
        if not rel_s:
            continue
        src = (ws / rel_s).resolve()
        dest = ws / rel
        if not src.exists():
            raise FileNotFoundError(f"missing snapshot {src}")
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dest)
        restored.append(str(dest.relative_to(ws)).replace("\\", "/"))
    if not restored:
        raise FileNotFoundError("snapshot record has no files")
    return restored


def markdown_table(data: dict[str, Any], series: str | None = None) -> str:
    lines = [
        f"# Iteration ledger — {data.get('caseName') or ''}",
        "",
        f"- 更新：`{data.get('updatedAt') or ''}`",
        "",
    ]
    keys = [series] if series else list((data.get("series") or {}).keys())
    if not keys:
        lines.append("（尚无版本）")
        lines.append("")
        return "\n".join(lines)
    for key in keys:
        block = (data.get("series") or {}).get(key) or {}
        lines += [
            f"## {key}",
            "",
            f"- 当前最佳：v{block.get('bestVersion')} @ **{block.get('bestScore')}**",
            "",
            "| V | Status | Score | Knob | Restored to | Summary |",
            "| --- | --- | --- | --- | --- | --- |",
        ]
        for rec in block.get("versions") or []:
            lines.append(
                "| {v} | {status} | {score} | {knob} | {restored} | {summary} |".format(
                    v=rec.get("v"),
                    status=rec.get("status"),
                    score=rec.get("score"),
                    knob=rec.get("knob") or "",
                    restored=rec.get("restoredTo") or "",
                    summary=(rec.get("summary") or "").replace("|", "/"),
                )
            )
        lines.append("")
    return "\n".join(lines)


def write_latest_md(workspace: Path, data: dict[str, Any]) -> Path:
    reviews = workspace.expanduser().resolve() / "reviews"
    reviews.mkdir(parents=True, exist_ok=True)
    path = reviews / "iterations-latest.md"
    path.write_text(markdown_table(data), encoding="utf-8")
    return path


def commit_iteration(
    *,
    workspace: Path,
    pass_id: str,
    score: float,
    knob: str = "other",
    summary: str = "",
    render: str | None = None,
    comparison: str | None = None,
    series: str | None = None,
    force_keep: bool = False,
    force_knob: bool = False,
    restore_on_reject: bool = True,
) -> dict[str, Any]:
    """Record a scored version. Reject + restore when it does not beat the bar.

    Returns a result dict. ``accepted`` is False on monotonic failure.
    """
    ws = workspace.expanduser().resolve()
    factory = ws / "src" / "createThingModel.js"
    if not ws.is_dir():
        raise FileNotFoundError(f"missing workspace {ws}")
    if not factory.exists():
        raise FileNotFoundError(f"missing factory {factory}")
    if knob not in VALID_KNOBS:
        raise ValueError(f"knob must be one of {', '.join(VALID_KNOBS)}")
    assert_knob_allowed(ws, knob, force=force_knob)
    if not 0.0 <= float(score) <= 1.0:
        raise ValueError("score must be in [0, 1]")

    series_id = series or pass_id
    scored = round_score(score)
    data = load_ledger(ws)
    block = series_state(data, series_id)
    versions: list[dict[str, Any]] = block["versions"]
    next_v = (versions[-1]["v"] + 1) if versions else 1
    best = latest_accepted(block)
    bar = round_score(best["score"]) if best is not None else None
    improved = best is None or beats(scored, bar)
    accepted = bool(improved or force_keep)
    status = "accepted" if accepted else "rejected"

    snap_root = snapshot_dir(ws, series_id)
    if accepted:
        snapshot = copy_tracked(ws, snap_root, f"v{next_v:03d}")
        restored_files: list[str] = []
        restored_to = None
    else:
        snapshot = copy_tracked(ws, snap_root, f"v{next_v:03d}-rejected")
        restored_to = best["v"] if best else None
        restored_files = []
        if restore_on_reject:
            restored_files = restore_tracked(ws, (best or {}).get("snapshot"))

    rec = {
        "v": next_v,
        "status": status,
        "score": scored,
        "passId": pass_id,
        "series": series_id,
        "knob": knob,
        "summary": summary,
        "createdAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "render": render,
        "comparison": comparison,
        "snapshot": snapshot,
        "barScore": bar,
        "restoredTo": restored_to,
        "forced": bool(force_keep and not improved),
    }
    versions.append(rec)
    if accepted:
        block["bestVersion"] = next_v
        block["bestScore"] = scored
    path = save_ledger(ws, data)
    md_path = write_latest_md(ws, data)

    reason = "first version in series" if best is None else (
        "score beat last accepted"
        if improved
        else (
            "force-keep weaker score"
            if force_keep
            else f"score {scored} did not beat last accepted v{best['v']} @ {bar}"
        )
    )
    return {
        "ok": accepted,
        "accepted": accepted,
        "rejected": not accepted,
        "status": status,
        "reason": reason,
        "version": rec,
        "bestVersion": block.get("bestVersion"),
        "bestScore": block.get("bestScore"),
        "restored": restored_files,
        "ledger": str(path),
        "markdown": str(md_path),
    }


def restore_best(*, workspace: Path, pass_id: str, series: str | None = None) -> dict[str, Any]:
    ws = workspace.expanduser().resolve()
    data = load_ledger(ws)
    block = series_state(data, series or pass_id)
    best = latest_accepted(block)
    if best is None:
        raise FileNotFoundError("no accepted version to restore")
    restored = restore_tracked(ws, best.get("snapshot"))
    return {
        "ok": True,
        "restoredTo": best["v"],
        "bestScore": best["score"],
        "restored": restored,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)

    def add_ws(p: argparse.ArgumentParser) -> None:
        p.add_argument("--workspace", type=Path, required=True)
        p.add_argument("--pass-id", default=None)
        p.add_argument("--series", default=None, help="defaults to --pass-id")

    c = sub.add_parser("commit", help="record a scored version; restore on non-improvement")
    add_ws(c)
    c.add_argument("--score", type=float, required=True)
    c.add_argument("--knob", choices=VALID_KNOBS, default="other")
    c.add_argument("--summary", default="")
    c.add_argument("--render", default=None)
    c.add_argument("--comparison", default=None)
    c.add_argument("--force-keep", action="store_true", help="keep even if score did not rise (human override)")
    c.add_argument(
        "--force-knob",
        action="store_true",
        help="bypass camera lock for massing knobs (human override only)",
    )
    c.add_argument("--no-restore", action="store_true", help="record reject without restoring files")

    s = sub.add_parser("status", help="print ledger")
    add_ws(s)
    s.add_argument("--json", action="store_true")

    r = sub.add_parser("restore", help="restore last accepted snapshot")
    add_ws(r)

    args = parser.parse_args(argv)
    ws = args.workspace
    try:
        if args.cmd == "commit":
            if not args.pass_id:
                raise ValueError("--pass-id is required for commit")
            result = commit_iteration(
                workspace=ws,
                pass_id=args.pass_id,
                score=args.score,
                knob=args.knob,
                summary=args.summary,
                render=args.render,
                comparison=args.comparison,
                series=args.series,
                force_keep=args.force_keep,
                force_knob=args.force_knob,
                restore_on_reject=not args.no_restore,
            )
            print(json.dumps(result, ensure_ascii=False, indent=2))
            if result["accepted"]:
                print(
                    f"ACCEPT v{result['version']['v']} score={result['version']['score']} "
                    f"(best v{result['bestVersion']} @ {result['bestScore']})",
                    file=sys.stderr,
                )
                return 0
            print(
                f"REJECT v{result['version']['v']} {result['reason']}; "
                f"factory restored to v{result['version'].get('restoredTo')}",
                file=sys.stderr,
            )
            return 1

        if args.cmd == "status":
            data = load_ledger(ws)
            if args.json:
                print(json.dumps(data, ensure_ascii=False, indent=2))
            else:
                key = args.series or args.pass_id
                print(markdown_table(data, series=key))
            return 0

        if args.cmd == "restore":
            if not args.pass_id and not args.series:
                raise ValueError("--pass-id or --series is required for restore")
            result = restore_best(
                workspace=ws,
                pass_id=args.pass_id or args.series,
                series=args.series,
            )
            print(json.dumps(result, ensure_ascii=False, indent=2))
            return 0
    except (OSError, ValueError, FileNotFoundError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    return 2


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Verify pass: compare modeled plates / GLB presence against drawing brief."""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from typing import Any


def _load(path: Path) -> dict[str, Any] | None:
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def verify_against_brief(case_dir: Path, *, tol: float = 0.08) -> dict[str, Any]:
    case_dir = Path(case_dir)
    reviews = case_dir / "reviews"
    brief = _load(reviews / "cad-drawing-brief.json")
    gate = _load(reviews / "cad-gate.json") or {}
    glb = case_dir / "exports" / "model.glb"
    script = case_dir / "scripts" / "build_scene.py"

    reasons: list[str] = []
    checks: list[dict[str, Any]] = []

    if not brief:
        reasons.append("缺少 reviews/cad-drawing-brief.json（先 Analyze）")
        doc = {
            "schema": "cad2blender.verify.v1",
            "ok": False,
            "phase": "verify",
            "reasons": reasons,
            "checks": checks,
        }
        (reviews / "cad-verify.json").write_text(
            json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        return doc

    if brief.get("status") != "ready":
        reasons.append(f"brief.status={brief.get('status')}，Analyze 未就绪（需 semantics）")

    env = brief.get("envelope") or {}
    floors_b = list(brief.get("floors") or [])
    plates = list(gate.get("plates") or [])
    gate_env = gate.get("envelope") or {}

    # Floor count
    expect_n = int((brief.get("building") or {}).get("floorCount") or len(floors_b) or 0)
    got_n = len(plates) if plates else 0
    if script.is_file():
        txt = script.read_text(encoding="utf-8", errors="ignore")
        floor_names = sorted(set(re.findall(r"mass-floor-(\d+)", txt)))
        if floor_names:
            got_n = max(got_n, len(floor_names))
    checks.append(
        {
            "id": "floorCount",
            "expect": expect_n,
            "got": got_n,
            "ok": got_n == expect_n and expect_n >= 1,
        }
    )
    if got_n != expect_n or expect_n < 1:
        reasons.append(f"层数不符：brief={expect_n} model={got_n}")

    # Per-floor W/D
    by_lv = {int(p.get("level") or 0): p for p in plates}
    for f in floors_b:
        lv = int(f.get("level") or 0)
        bb = f.get("bbox") or {}
        ew, ed = float(bb.get("width") or 0), float(bb.get("depth") or 0)
        p = by_lv.get(lv) or {}
        gw, gd = float(p.get("w") or 0), float(p.get("d") or 0)
        if gw <= 0 and gate_env:
            # fallback envelope only for max floor
            gw, gd = float(gate_env.get("w") or 0), float(gate_env.get("d") or 0)
        ok_w = ew <= 0 or abs(gw - ew) / max(ew, 0.1) <= tol
        ok_d = ed <= 0 or abs(gd - ed) / max(ed, 0.1) <= tol
        row = {
            "id": f"floor-{lv:02d}-footprint",
            "expect": {"w": ew, "d": ed},
            "got": {"w": gw, "d": gd},
            "ok": ok_w and ok_d and gw > 0 and gd > 0,
        }
        checks.append(row)
        if not row["ok"]:
            reasons.append(
                f"L{lv} 平面尺寸偏差> {int(tol*100)}%：brief {ew:.2f}×{ed:.2f} vs model {gw:.2f}×{gd:.2f}"
            )

    # Envelope H
    eh = float(env.get("h") or 0)
    gh = float(gate_env.get("h") or 0)
    ok_h = eh <= 0 or abs(gh - eh) / max(eh, 0.1) <= tol
    checks.append(
        {
            "id": "envelopeH",
            "expect": eh,
            "got": gh,
            "ok": ok_h and gh > 0,
        }
    )
    if not (ok_h and gh > 0):
        reasons.append(f"总高不符：brief H={eh} model H={gh}")

    glb_ok = glb.is_file() and glb.stat().st_size >= 200
    checks.append(
        {
            "id": "glb",
            "expect": "exports/model.glb ≥200B",
            "got": glb.stat().st_size if glb.is_file() else 0,
            "ok": glb_ok,
        }
    )
    if not glb_ok:
        reasons.append("缺少有效 exports/model.glb")

    # No wall-forest
    if script.is_file():
        txt = script.read_text(encoding="utf-8", errors="ignore")
        wall_forest = bool(re.search(r"cad-wall-\d+", txt)) and not re.search(
            r"mass-floor-", txt
        )
        checks.append({"id": "notWallForest", "ok": not wall_forest})
        if wall_forest:
            reasons.append("仍是全图挤墙，不是 brief 驱动外立面")

    ok = len(reasons) == 0 and all(c.get("ok") for c in checks)
    doc = {
        "schema": "cad2blender.verify.v1",
        "ok": ok,
        "phase": "verify",
        "tol": tol,
        "briefStatus": brief.get("status"),
        "envelope": env,
        "checks": checks,
        "reasons": reasons,
        "fixHints": []
        if ok
        else [
            "核对 reviews/cad-drawing-brief.json 与 cad-gate.json",
            "尺寸偏差大则重跑 continue（按 brief 建模）",
            "无 GLB 则跑 Blender 导出",
        ],
    }
    reviews.mkdir(parents=True, exist_ok=True)
    (reviews / "cad-verify.json").write_text(
        json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return doc


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--case-dir", required=True)
    p.add_argument("--tol", type=float, default=0.08)
    args = p.parse_args(argv)
    doc = verify_against_brief(Path(args.case_dir), tol=args.tol)
    print("CAD_VERIFY_OK" if doc.get("ok") else "CAD_VERIFY_FAIL", doc.get("reasons") or [])
    return 0 if doc.get("ok") else 2


if __name__ == "__main__":
    raise SystemExit(main())

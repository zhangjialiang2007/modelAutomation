#!/usr/bin/env python3
"""Analyze pass: build reviews/cad-drawing-brief.json from CAD parse artifacts.

Pipeline contract:
  1) Analyze  → brief (titles / per-floor footprint / dims basis)
  2) Model    → generate_exterior_scene reads ONLY the brief
  3) Verify   → verify_against_brief checks model vs brief
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

from footprints import build_footprints_doc


BRIEF_REL = "reviews/cad-drawing-brief.json"
BRIEF_SCHEMA = "cad2blender.drawing-brief.v1"


def _load(path: Path) -> dict[str, Any] | None:
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def _round(n: float, k: int = 3) -> float:
    return round(float(n), k)


def build_drawing_brief(case_dir: Path, *, require_semantics: bool = False) -> dict[str, Any]:
    case_dir = Path(case_dir)
    reviews = case_dir / "reviews"
    man = _load(reviews / "cad-manifest.json") or {}
    clusters = _load(reviews / "cad-clusters.json") or {}
    sem = _load(reviews / "cad-semantics.json")
    if require_semantics and not sem:
        raise FileNotFoundError("缺少 cad-semantics.json（Analyze 未完成：先 derive）")

    footprints = build_footprints_doc(case_dir)
    building_meta = clusters.get("building") or {}
    floors_meta = list(building_meta.get("floors") or [])
    fp_by_lv = {
        int(f.get("level") or 0): f for f in (footprints.get("floors") or [])
    }

    storey = 3.0
    entry = "south"
    window_band = True
    entry_recess = 0.45
    if sem:
        storey = float(sem.get("storeyHeightM") or sem.get("wallHeightM") or storey)
        hints = sem.get("facadeHints") or {}
        entry = str(hints.get("entrySide") or entry).lower()
        window_band = hints.get("windowBand", True) is not False
        entry_recess = float(hints.get("entryRecessM") or entry_recess)

    storey = max(2.4, min(4.5, storey))
    if entry not in ("north", "south", "east", "west"):
        entry = "south"

    floor_rows: list[dict[str, Any]] = []
    if floors_meta:
        for f in sorted(floors_meta, key=lambda x: int(x.get("level") or 0)):
            lv = int(f.get("level") or 0)
            if lv < 1:
                continue
            fp_entry = fp_by_lv.get(lv) or {}
            fp = dict(fp_entry.get("footprint") or {})
            bb = fp.get("bbox") or f.get("bbox") or {}
            w = float(bb.get("width") or 0)
            d = float(bb.get("depth") or 0)
            poly = fp.get("polygonLocal") or []
            if (not poly or len(poly) < 3) and w >= 0.5 and d >= 0.5:
                poly = [
                    [-w / 2, -d / 2],
                    [w / 2, -d / 2],
                    [w / 2, d / 2],
                    [-w / 2, d / 2],
                ]
            floor_rows.append(
                {
                    "level": lv,
                    "label": f.get("label") or f"L{lv}",
                    "clusterId": f.get("clusterId"),
                    "wallCount": f.get("wallCount"),
                    "bbox": {
                        "width": _round(w),
                        "depth": _round(d),
                        "minX": _round(float(bb.get("minX") or 0)),
                        "minY": _round(float(bb.get("minY") or 0)),
                        "maxX": _round(float(bb.get("maxX") or 0)),
                        "maxY": _round(float(bb.get("maxY") or 0)),
                    },
                    "footprint": {
                        "polygonLocal": poly,
                        "area": _round(float(fp.get("area") or (w * d))),
                        "vertexCount": len(poly),
                        "method": footprints.get("method") or "convex-hull-per-floor",
                    },
                    "dimsBasis": "CAD wall-segment convex hull (meters)",
                    "openings": {
                        "inventFacade": True,
                        "windowBand": window_band,
                        "entryRecessM": _round(entry_recess) if lv == 1 else 0.0,
                        "balcony": lv >= 2,
                    },
                }
            )
    else:
        # Single-cluster fallback
        cid = (
            (sem or {}).get("selectedClusterId")
            or building_meta.get("primaryClusterId")
            or clusters.get("defaultClusterId")
        )
        cl = next(
            (c for c in (clusters.get("clusters") or []) if c.get("id") == cid),
            (clusters.get("clusters") or [None])[0],
        )
        if not cl:
            raise ValueError("无法从 clusters 建立 drawing brief")
        bb = cl.get("bbox") or {}
        w = float(bb.get("width") or 0)
        d = float(bb.get("depth") or 0)
        n = max(1, min(40, int((sem or {}).get("floors") or building_meta.get("floorCount") or 1)))
        poly = [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]]
        for lv in range(1, n + 1):
            floor_rows.append(
                {
                    "level": lv,
                    "label": f"L{lv}",
                    "clusterId": cl.get("id"),
                    "wallCount": cl.get("wallCount"),
                    "bbox": {
                        "width": _round(w),
                        "depth": _round(d),
                        "minX": _round(float(bb.get("minX") or 0)),
                        "minY": _round(float(bb.get("minY") or 0)),
                        "maxX": _round(float(bb.get("maxX") or 0)),
                        "maxY": _round(float(bb.get("maxY") or 0)),
                    },
                    "footprint": {
                        "polygonLocal": poly,
                        "area": _round(w * d),
                        "vertexCount": 4,
                        "method": "bbox-fallback",
                    },
                    "dimsBasis": "CAD cluster bbox (meters)",
                    "openings": {
                        "inventFacade": True,
                        "windowBand": window_band,
                        "entryRecessM": _round(entry_recess) if lv == 1 else 0.0,
                        "balcony": lv >= 2,
                    },
                }
            )

    if not floor_rows:
        raise ValueError("drawing brief 无楼层")

    max_w = max(float(f["bbox"]["width"]) for f in floor_rows)
    max_d = max(float(f["bbox"]["depth"]) for f in floor_rows)
    floor_count = max(int(f["level"]) for f in floor_rows)
    if sem and int(sem.get("floors") or 0) > floor_count:
        floor_count = int(sem["floors"])
    total_h = _round(floor_count * storey)

    titles = []
    for t in clusters.get("floorTitles") or []:
        titles.append(
            {
                "text": t.get("text"),
                "level": t.get("level"),
                "skip": bool(t.get("skip")),
                "x": t.get("x"),
                "y": t.get("y"),
            }
        )

    titles_ok = any(
        (not t.get("skip")) and t.get("level") for t in titles
    ) or len(floor_rows) >= 1
    geometry_ok = all(
        float(f["bbox"]["width"]) >= 0.5 and float(f["bbox"]["depth"]) >= 0.5
        for f in floor_rows
    )
    notes: list[str] = []
    if not sem:
        notes.append("semantics 未写入：立面提示用默认；derive 后会合并进 brief")
    notes.append("立面图纸缺失时按平面节奏脑补门窗/入口/阳台")
    if building_meta.get("note"):
        notes.append(str(building_meta["note"]))

    ready = bool(sem) and titles_ok and geometry_ok and len(floor_rows) >= 1

    brief: dict[str, Any] = {
        "schema": BRIEF_SCHEMA,
        "phase": "analyze",
        "status": "ready" if ready else "partial",
        "drawingTitles": titles,
        "building": {
            "mode": building_meta.get("mode")
            or clusters.get("mode")
            or (sem or {}).get("mode")
            or "multi-floor-sheets",
            "floorCount": floor_count,
            "storeyHeightM": _round(storey),
            "totalHeightM": total_h,
            "entrySide": entry,
            "windowBand": window_band,
            "entryRecessM": _round(entry_recess),
            "balcony": floor_count >= 2,
            "omitInteriorWalls": True,
            "primaryClusterId": building_meta.get("primaryClusterId")
            or (sem or {}).get("selectedClusterId")
            or clusters.get("defaultClusterId"),
        },
        "floors": floor_rows,
        "envelope": {
            "w": _round(max_w),
            "d": _round(max_d),
            "h": total_h,
        },
        "checks": {
            "titlesOk": titles_ok,
            "geometryOk": geometry_ok,
            "dimsBasis": "CAD wall segments + floor titles (meters)",
            "missingElevations": True,
            "semanticsMerged": bool(sem),
            "notes": notes,
        },
        "sources": {
            "manifestWallCount": man.get("wallCount"),
            "clusters": "reviews/cad-clusters.json",
            "footprints": "reviews/cad-footprints.json",
            "semantics": "reviews/cad-semantics.json" if sem else None,
        },
        "workflow": ["analyze", "model", "verify"],
        "note": "先核对图名/几何/尺寸依据，再按 brief 建模，再对尺交付",
    }

    out = case_dir / BRIEF_REL
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(brief, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return brief


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--case-dir", required=True)
    p.add_argument("--require-semantics", action="store_true")
    args = p.parse_args(argv)
    try:
        brief = build_drawing_brief(
            Path(args.case_dir), require_semantics=args.require_semantics
        )
    except Exception as e:
        print(f"CAD_BRIEF_FAIL {e}")
        return 2
    print(
        "CAD_BRIEF_OK",
        brief.get("status"),
        "floors",
        brief.get("building", {}).get("floorCount"),
        "env",
        brief.get("envelope"),
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

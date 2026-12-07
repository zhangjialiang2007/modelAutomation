#!/usr/bin/env python3
"""Compute per-floor exterior footprints (convex hull) from CAD wall segments."""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
from typing import Any


def convex_hull(points: list[tuple[float, float]]) -> list[tuple[float, float]]:
    pts = sorted(set((round(p[0], 4), round(p[1], 4)) for p in points))
    if len(pts) <= 2:
        return pts

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower: list[tuple[float, float]] = []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    upper: list[tuple[float, float]] = []
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return lower[:-1] + upper[:-1]


def _bbox(poly: list[tuple[float, float]]) -> dict[str, float]:
    xs = [p[0] for p in poly]
    ys = [p[1] for p in poly]
    return {
        "minX": min(xs),
        "minY": min(ys),
        "maxX": max(xs),
        "maxY": max(ys),
        "width": max(xs) - min(xs),
        "depth": max(ys) - min(ys),
    }


def footprint_from_walls(walls: list[dict]) -> dict[str, Any] | None:
    pts: list[tuple[float, float]] = []
    for w in walls:
        try:
            pts.append((float(w["a"][0]), float(w["a"][1])))
            pts.append((float(w["b"][0]), float(w["b"][1])))
        except Exception:
            continue
    if len(pts) < 3:
        return None
    hull = convex_hull(pts)
    if len(hull) < 3:
        # fallback rectangle from points
        bb = _bbox(pts)
        hull = [
            (bb["minX"], bb["minY"]),
            (bb["maxX"], bb["minY"]),
            (bb["maxX"], bb["maxY"]),
            (bb["minX"], bb["maxY"]),
        ]
    bb = _bbox(hull)
    cx = (bb["minX"] + bb["maxX"]) * 0.5
    cy = (bb["minY"] + bb["maxY"]) * 0.5
    local = [[round(p[0] - cx, 3), round(p[1] - cy, 3)] for p in hull]
    # area (shoelace)
    area = 0.0
    for i in range(len(local)):
        x1, y1 = local[i]
        x2, y2 = local[(i + 1) % len(local)]
        area += x1 * y2 - x2 * y1
    area = abs(area) * 0.5
    return {
        "polygonLocal": local,
        "bbox": {k: round(float(v), 3) for k, v in bb.items()},
        "cx": round(cx, 3),
        "cy": round(cy, 3),
        "area": round(area, 3),
        "vertexCount": len(local),
    }


def build_footprints_doc(case_dir: Path) -> dict[str, Any]:
    case_dir = Path(case_dir)
    man = json.loads((case_dir / "reviews" / "cad-manifest.json").read_text(encoding="utf-8"))
    clusters = json.loads(
        (case_dir / "reviews" / "cad-clusters.json").read_text(encoding="utf-8")
    )
    walls_by_id = {str(w.get("id")): w for w in (man.get("walls") or [])}
    building = clusters.get("building") or {}
    floors_meta = list(building.get("floors") or [])
    if not floors_meta:
        # single default cluster
        cid = clusters.get("defaultClusterId")
        cl = next((c for c in clusters.get("clusters") or [] if c.get("id") == cid), None)
        if cl:
            floors_meta = [
                {
                    "level": 1,
                    "label": "L1",
                    "clusterId": cl["id"],
                }
            ]

    cluster_map = {c["id"]: c for c in (clusters.get("clusters") or [])}
    floors_out: list[dict[str, Any]] = []
    for f in sorted(floors_meta, key=lambda x: int(x.get("level") or 0)):
        lv = int(f.get("level") or 0)
        if lv < 1:
            continue
        cid = str(f.get("clusterId") or "")
        cl = cluster_map.get(cid) or {}
        wall_ids = cl.get("wallIds") or []
        walls = [walls_by_id[i] for i in wall_ids if i in walls_by_id]
        fp = footprint_from_walls(walls)
        if not fp:
            bb = cl.get("bbox") or f.get("bbox") or {}
            w = float(bb.get("width") or 1)
            d = float(bb.get("depth") or 1)
            fp = {
                "polygonLocal": [
                    [-w / 2, -d / 2],
                    [w / 2, -d / 2],
                    [w / 2, d / 2],
                    [-w / 2, d / 2],
                ],
                "bbox": bb,
                "cx": 0.0,
                "cy": 0.0,
                "area": w * d,
                "vertexCount": 4,
                "fallback": "bbox",
            }
        floors_out.append(
            {
                "level": lv,
                "label": f.get("label"),
                "clusterId": cid,
                "footprint": fp,
            }
        )

    doc = {
        "schema": "cad2blender.footprints.v1",
        "method": "convex-hull-per-floor",
        "floorCount": len(floors_out),
        "floors": floors_out,
        "note": "每层外轮廓=该层方案墙段凸包；局部坐标已居中，便于叠层",
    }
    out = case_dir / "reviews" / "cad-footprints.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return doc


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--case-dir", required=True)
    args = p.parse_args(argv)
    doc = build_footprints_doc(Path(args.case_dir))
    print("CAD_FOOTPRINTS_OK", doc["floorCount"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

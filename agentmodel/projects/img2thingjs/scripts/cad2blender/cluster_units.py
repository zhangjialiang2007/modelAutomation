#!/usr/bin/env python3
"""P1: cluster cad-manifest wall segments into unit footprints.

Writes reviews/cad-clusters.json and optional renders/cad-cluster-{id}.png crops.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path
from typing import Any


def _dist(a: list[float], b: list[float]) -> float:
    return math.hypot(a[0] - b[0], a[1] - b[1])


def _bbox_of_walls(walls: list[dict]) -> dict[str, float]:
    xs: list[float] = []
    ys: list[float] = []
    for w in walls:
        xs.extend([float(w["a"][0]), float(w["b"][0])])
        ys.extend([float(w["a"][1]), float(w["b"][1])])
    return {
        "minX": min(xs),
        "minY": min(ys),
        "maxX": max(xs),
        "maxY": max(ys),
        "width": max(xs) - min(xs),
        "depth": max(ys) - min(ys),
    }


class UnionFind:
    def __init__(self, n: int):
        self.p = list(range(n))
        self.r = [0] * n

    def find(self, x: int) -> int:
        while self.p[x] != x:
            self.p[x] = self.p[self.p[x]]
            x = self.p[x]
        return x

    def union(self, a: int, b: int) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra == rb:
            return
        if self.r[ra] < self.r[rb]:
            self.p[ra] = rb
        elif self.r[ra] > self.r[rb]:
            self.p[rb] = ra
        else:
            self.p[rb] = ra
            self.r[ra] += 1


def _quantize(pt: tuple[float, float], q: float) -> tuple[int, int]:
    return (int(round(pt[0] / q)), int(round(pt[1] / q)))


def cluster_walls(walls: list[dict], gap: float | None = None) -> list[dict[str, Any]]:
    """Union-find on endpoints (+ midpoints) with spatial hash."""
    if not walls:
        return []
    # Adaptive gap: ~0.8m or 3% of overall span
    bb_all = _bbox_of_walls(walls)
    span = max(bb_all["width"], bb_all["depth"], 1.0)
    gap = float(gap) if gap is not None else max(0.6, min(2.5, span * 0.025))
    q = max(gap * 0.5, 0.15)

    n = len(walls)
    uf = UnionFind(n)
    buckets: dict[tuple[int, int], list[tuple[int, tuple[float, float]]]] = {}

    def add_point(i: int, pt: tuple[float, float]) -> None:
        key = _quantize(pt, q)
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                neigh = buckets.get((key[0] + dx, key[1] + dy))
                if not neigh:
                    continue
                for j, pt2 in neigh:
                    if j == i:
                        continue
                    if math.hypot(pt[0] - pt2[0], pt[1] - pt2[1]) <= gap:
                        uf.union(i, j)
        buckets.setdefault(key, []).append((i, pt))

    for i, w in enumerate(walls):
        a = (float(w["a"][0]), float(w["a"][1]))
        b = (float(w["b"][0]), float(w["b"][1]))
        mid = ((a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5)
        add_point(i, a)
        add_point(i, b)
        add_point(i, mid)

    groups: dict[int, list[int]] = {}
    for i in range(n):
        r = uf.find(i)
        groups.setdefault(r, []).append(i)

    clusters: list[dict[str, Any]] = []
    for idxs in groups.values():
        segs = [walls[i] for i in idxs]
        if len(segs) < 4:
            continue
        bb = _bbox_of_walls(segs)
        area = max(bb["width"], 0.1) * max(bb["depth"], 0.1)
        # Drop tiny noise clusters (< ~4 m²) and huge sheet-wide leftovers later
        if area < 4.0:
            continue
        wall_ids = [str(w.get("id") or f"wall-{i:04d}") for i, w in zip(idxs, segs)]
        clusters.append(
            {
                "wallIds": wall_ids,
                "wallCount": len(wall_ids),
                "bbox": bb,
                "area": round(area, 3),
            }
        )

    # Prefer mid-size residential footprints; drop clusters that cover almost whole sheet
    sheet_area = max(bb_all["width"], 0.1) * max(bb_all["depth"], 0.1)
    filtered = [
        c
        for c in clusters
        if c["area"] < sheet_area * 0.85 or len(clusters) == 1
    ]
    if not filtered:
        filtered = clusters

    filtered.sort(key=lambda c: -float(c["area"]))
    # Cap to top 24 for LLM
    filtered = filtered[:24]
    for i, c in enumerate(filtered):
        c["id"] = f"unit-{i:02d}"
    return filtered


def render_cluster_previews(
    case_dir: Path,
    clusters: list[dict],
    walls_by_id: dict[str, dict],
) -> None:
    """Redraw each cluster plan (more reliable than cropping the sheet PNG)."""
    try:
        from PIL import Image, ImageDraw  # type: ignore
    except Exception:
        return
    out_dir = case_dir / "renders"
    out_dir.mkdir(parents=True, exist_ok=True)
    size = 768
    for c in clusters:
        segs = [walls_by_id[i] for i in c.get("wallIds") or [] if i in walls_by_id]
        if len(segs) < 2:
            continue
        bb = c["bbox"]
        pad = 0.08
        span = max(float(bb["width"]), float(bb["depth"]), 1e-3)
        margin = span * pad
        min_x = float(bb["minX"]) - margin
        min_y = float(bb["minY"]) - margin
        span2 = span * (1 + 2 * pad)
        img = Image.new("RGB", (size, size), (248, 250, 252))
        draw = ImageDraw.Draw(img)

        def xy(x: float, y: float) -> tuple[float, float]:
            u = (x - min_x) / span2 * (size - 1)
            v = (1.0 - (y - min_y) / span2) * (size - 1)
            return u, v

        for s in segs:
            draw.line(
                [xy(float(s["a"][0]), float(s["a"][1])), xy(float(s["b"][0]), float(s["b"][1]))],
                fill=(30, 41, 59),
                width=2,
            )
        rel = f"renders/cad-cluster-{c['id']}.png"
        img.save(case_dir / rel, format="PNG")
        c["previewRel"] = rel.replace("\\", "/")


def _parse_floor_level(label: str) -> tuple[int | None, bool]:
    """Return (level, skip). skip=True for ceiling/reflected plans."""
    import re

    s = str(label or "")
    if re.search(r"天花|吊顶|顶棚|ceiling", s, re.I):
        return None, True
    if re.search(r"屋面|屋顶|RF|屋顶层", s, re.I):
        return 99, False  # roof — keep as top marker, level remapped later
    # 地下
    m = re.search(r"地下\s*([一二三四五六七八九十\d]+)\s*层", s)
    if m:
        return -_cn_or_int(m.group(1)), False
    if re.search(r"\bB1\b|负一层|地下一层", s, re.I):
        return -1, False
    # 首层 / 一层 / 二层 …
    if re.search(r"首层|一层|1\s*层|1F|Ground", s, re.I):
        return 1, False
    m = re.search(r"([二三四五六七八九十\d]+)\s*层", s)
    if m:
        return _cn_or_int(m.group(1)), False
    m = re.search(r"(\d+)\s*[Ff层]", s)
    if m:
        return int(m.group(1)), False
    return None, False


def _cn_or_int(tok: str) -> int:
    cn = {
        "一": 1,
        "二": 2,
        "三": 3,
        "四": 4,
        "五": 5,
        "六": 6,
        "七": 7,
        "八": 8,
        "九": 9,
        "十": 10,
    }
    t = str(tok).strip()
    if t.isdigit():
        return int(t)
    if t in cn:
        return cn[t]
    if t.startswith("十") and len(t) == 2:
        return 10 + cn.get(t[1], 0)
    return 1


def extract_floor_titles(case_dir: Path, scale_to_m: float) -> list[dict[str, Any]]:
    """Read 平面图 titles from DXF (meters)."""
    import re

    dxf = case_dir / "cad" / "source.dxf"
    if not dxf.is_file():
        return []
    try:
        import ezdxf  # type: ignore
    except Exception:
        return []
    try:
        doc = ezdxf.readfile(str(dxf))
    except Exception:
        return []
    titles: list[dict[str, Any]] = []
    for e in doc.modelspace():
        if e.dxftype() not in ("TEXT", "MTEXT"):
            continue
        try:
            s = e.plain_text() if e.dxftype() == "MTEXT" else e.dxf.text
        except Exception:
            continue
        s = str(s).replace("\n", "").strip()
        if not re.search(r"平面图|屋面图|屋顶平面", s):
            continue
        if re.search(r"工程|版权|说明|尺寸需", s):
            continue
        try:
            ins = e.dxf.insert
            x, y = float(ins.x) * scale_to_m, float(ins.y) * scale_to_m
        except Exception:
            continue
        level, skip = _parse_floor_level(s)
        titles.append(
            {
                "text": s,
                "x": x,
                "y": y,
                "level": level,
                "skip": skip,
            }
        )
    return titles


def assemble_building_from_floors(
    clusters: list[dict],
    titles: list[dict],
) -> dict[str, Any] | None:
    """Sheet has multiple floor plans of ONE building (not N households).

    Duplicate titles (same 二层×3) → keep richest cluster per level.
    """
    if not titles or not clusters:
        return None
    usable = [t for t in titles if not t.get("skip") and t.get("level") is not None]
    if len(usable) < 1:
        return None

    # Assign each cluster to nearest title
    for c in clusters:
        bb = c["bbox"]
        cx = (float(bb["minX"]) + float(bb["maxX"])) * 0.5
        cy = (float(bb["minY"]) + float(bb["maxY"])) * 0.5
        best = min(
            titles,
            key=lambda t: (float(t["x"]) - cx) ** 2 + (float(t["y"]) - cy) ** 2,
        )
        c["floorLabel"] = best["text"]
        c["floorLevel"] = best.get("level")
        c["floorSkip"] = bool(best.get("skip"))

    # Group by floor level (ignore ceiling)
    by_level: dict[int, list[dict]] = {}
    for c in clusters:
        if c.get("floorSkip"):
            continue
        lv = c.get("floorLevel")
        if lv is None:
            continue
        by_level.setdefault(int(lv), []).append(c)

    if len(by_level) < 1:
        return None

    # Remap roof 99 → max+1
    levels = sorted(k for k in by_level if k != 99)
    if 99 in by_level:
        roof_lv = (max(levels) if levels else 0) + 1
        by_level[roof_lv] = by_level.pop(99)
        levels = sorted(by_level.keys())

    floors_out: list[dict[str, Any]] = []
    for lv in levels:
        cands = by_level[lv]
        # Prefer densest plan (most walls) among duplicate sheets of same floor
        best = max(cands, key=lambda c: int(c.get("wallCount") or 0))
        floors_out.append(
            {
                "level": lv,
                "label": best.get("floorLabel"),
                "clusterId": best["id"],
                "wallCount": best.get("wallCount"),
                "bbox": best["bbox"],
                "area": best.get("area"),
                "duplicateSheets": len(cands),
            }
        )

    if not floors_out:
        return None

    # Primary footprint: prefer mid residential floor (not tiny roof), else max area
    mid = [f for f in floors_out if 1 <= int(f["level"]) <= 20]
    primary = max(mid or floors_out, key=lambda f: float(f.get("area") or 0))
    floor_count = max(int(f["level"]) for f in floors_out if int(f["level"]) > 0)
    if floor_count < 1:
        floor_count = len(floors_out)

    return {
        "mode": "multi-floor-sheets",
        "floorCount": floor_count,
        "floors": floors_out,
        "primaryClusterId": primary["clusterId"],
        "primaryLabel": primary.get("label"),
        "note": "图面多块是同一栋楼的各层平面（含重复出图）；按图名叠层，不是多户。",
    }


def cluster_manifest(case_dir: Path, gap: float | None = None) -> dict[str, Any]:
    case_dir = Path(case_dir)
    man_path = case_dir / "reviews" / "cad-manifest.json"
    if not man_path.is_file():
        raise FileNotFoundError(f"缺少 {man_path}")
    man = json.loads(man_path.read_text(encoding="utf-8"))
    walls = list(man.get("walls") or [])
    if len(walls) < 1:
        raise ValueError("cad-manifest 无墙段")

    clusters = cluster_walls(walls, gap=gap)
    if not clusters:
        bb = man.get("bbox") or _bbox_of_walls(walls)
        clusters = [
            {
                "id": "unit-00",
                "wallIds": [str(w.get("id")) for w in walls],
                "wallCount": len(walls),
                "bbox": bb,
                "area": round(
                    max(float(bb.get("width") or 1), 0.1)
                    * max(float(bb.get("depth") or 1), 0.1),
                    3,
                ),
            }
        ]

    walls_by_id = {str(w.get("id")): w for w in walls}
    render_cluster_previews(case_dir, clusters, walls_by_id)

    scale = float(man.get("scaleToMeters") or 1.0)
    titles = extract_floor_titles(case_dir, scale)
    building = assemble_building_from_floors(clusters, titles)

    if building:
        default_id = building["primaryClusterId"]
        mode = "multi-floor-sheets"
        note = building["note"]
    else:
        default_id = clusters[0]["id"]
        mode = "multi-unit-guess"
        note = "未识别层平面图名；暂按最大连通块。若实为多层平面请检查图名文字。"

    doc = {
        "schema": "cad2blender.clusters.v1",
        "mode": mode,
        "clusterCount": len(clusters),
        "defaultClusterId": default_id,
        "gapM": gap,
        "floorTitles": titles,
        "building": building,
        "clusters": clusters,
        "note": note,
    }
    out = case_dir / "reviews" / "cad-clusters.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return doc


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="Cluster CAD walls / detect floor sheets")
    p.add_argument("--case-dir", required=True)
    p.add_argument("--gap", type=float, default=None)
    args = p.parse_args(argv)
    try:
        doc = cluster_manifest(Path(args.case_dir), gap=args.gap)
    except Exception as e:
        print(f"CAD_CLUSTER_FAIL {e}", file=sys.stderr)
        return 2
    b = doc.get("building") or {}
    print(
        "CAD_CLUSTER_OK",
        doc["mode"],
        "sheets",
        doc["clusterCount"],
        "floors",
        b.get("floorCount"),
        "primary",
        doc["defaultClusterId"],
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

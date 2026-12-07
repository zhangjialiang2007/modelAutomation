#!/usr/bin/env python3
"""P0: parse architectural plan DXF → reviews/cad-manifest.json.

Extracts LINE / LWPOLYLINE / POLYLINE as wall centerlines (or wall edges),
normalizes units to meters, and writes a durable manifest for scene generation.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path
from typing import Any


INSUNITS_TO_METERS = {
    0: 1.0,  # unitless — treat as meters
    1: 0.0254,  # inches
    2: 0.3048,  # feet
    4: 0.001,  # mm
    5: 0.01,  # cm
    6: 1.0,  # m
}


def _dist(a: tuple[float, float], b: tuple[float, float]) -> float:
    return math.hypot(a[0] - b[0], a[1] - b[1])


def _seg_key(a: tuple[float, float], b: tuple[float, float], q: float = 1e-4) -> tuple:
    ax, ay = round(a[0] / q) * q, round(a[1] / q) * q
    bx, by = round(b[0] / q) * q, round(b[1] / q) * q
    if (ax, ay) <= (bx, by):
        return (ax, ay, bx, by)
    return (bx, by, ax, ay)


def detect_scale_to_meters(doc) -> tuple[float, str]:
    try:
        insunits = int(doc.header.get("$INSUNITS", 0) or 0)
    except Exception:
        insunits = 0
    if insunits in INSUNITS_TO_METERS:
        return INSUNITS_TO_METERS[insunits], f"INSUNITS={insunits}"
    return 1.0, "INSUNITS=unknown→m"


def guess_scale_from_extents(segs_raw: list[dict], scale: float) -> tuple[float, str]:
    """If extents look like mm drawings mislabeled as meters, downscale."""
    if not segs_raw:
        return scale, "no-extents"
    xs: list[float] = []
    ys: list[float] = []
    for s in segs_raw:
        xs.extend([s["a"][0] * scale, s["b"][0] * scale])
        ys.extend([s["a"][1] * scale, s["b"][1] * scale])
    span = max(max(xs) - min(xs), max(ys) - min(ys))
    # Typical floor plan 5–200 m; if > 800 treat as mm
    if span > 800:
        return scale * 0.001, f"auto-mm(span={span:.1f})"
    if span > 80 and scale == 1.0:
        # could be cm
        return scale * 0.01, f"auto-cm(span={span:.1f})"
    return scale, f"span={span:.2f}m"


def extract_segments(doc) -> tuple[list[dict], list[str]]:
    msp = doc.modelspace()
    segs: list[dict] = []
    layers: set[str] = set()
    seen: set[tuple] = set()

    def add_seg(a, b, layer: str, entity: str):
        if _dist(a, b) < 1e-9:
            return
        key = _seg_key(a, b)
        if key in seen:
            return
        seen.add(key)
        layers.add(layer)
        segs.append(
            {
                "a": [float(a[0]), float(a[1])],
                "b": [float(b[0]), float(b[1])],
                "layer": layer,
                "entity": entity,
            }
        )

    for e in msp:
        et = e.dxftype()
        layer = str(e.dxf.layer or "0")
        if et == "LINE":
            a = (float(e.dxf.start.x), float(e.dxf.start.y))
            b = (float(e.dxf.end.x), float(e.dxf.end.y))
            add_seg(a, b, layer, "LINE")
        elif et == "LWPOLYLINE":
            pts = [(float(p[0]), float(p[1])) for p in e.get_points("xy")]
            closed = bool(e.closed)
            for i in range(len(pts) - 1):
                add_seg(pts[i], pts[i + 1], layer, "LWPOLYLINE")
            if closed and len(pts) >= 2:
                add_seg(pts[-1], pts[0], layer, "LWPOLYLINE")
        elif et == "POLYLINE":
            pts = []
            for v in e.vertices:
                pts.append((float(v.dxf.location.x), float(v.dxf.location.y)))
            closed = bool(e.is_closed)
            for i in range(len(pts) - 1):
                add_seg(pts[i], pts[i + 1], layer, "POLYLINE")
            if closed and len(pts) >= 2:
                add_seg(pts[-1], pts[0], layer, "POLYLINE")

    return segs, sorted(layers)


WALL_LAYER_HINTS = (
    "wall",
    "walls",
    "墙",
    "墙体",
    "a-wall",
    "a-walls",
    "arch",
    "建筑",
    "outline",
    "外墙",
    "内墙",
)


def filter_wall_segments(segs: list[dict]) -> list[dict]:
    hinted = [
        s
        for s in segs
        if any(h in str(s.get("layer") or "").lower() for h in WALL_LAYER_HINTS)
    ]
    if len(hinted) >= 4:
        return hinted
    # Fallback: keep all but drop annotation-ish layers
    skip = ("dim", "text", "hatch", "defpoints", "标注", "轴", "axis", "grid")
    kept = [
        s
        for s in segs
        if not any(k in str(s.get("layer") or "").lower() for k in skip)
    ]
    return kept if kept else segs


def bbox_of(segs: list[dict], scale: float) -> dict[str, float]:
    xs: list[float] = []
    ys: list[float] = []
    for s in segs:
        xs.extend([s["a"][0] * scale, s["b"][0] * scale])
        ys.extend([s["a"][1] * scale, s["b"][1] * scale])
    return {
        "minX": min(xs),
        "minY": min(ys),
        "maxX": max(xs),
        "maxY": max(ys),
        "width": max(xs) - min(xs),
        "depth": max(ys) - min(ys),
    }


def render_preview_png(segs: list[dict], scale: float, out: Path, size: int = 1024) -> bool:
    try:
        from PIL import Image, ImageDraw  # type: ignore
    except Exception:
        return False
    if not segs:
        return False
    bb = bbox_of(segs, scale)
    pad = 0.05
    w = max(bb["width"], 1e-3)
    d = max(bb["depth"], 1e-3)
    span = max(w, d)
    margin = span * pad
    min_x = bb["minX"] - margin
    min_y = bb["minY"] - margin
    span2 = span * (1 + 2 * pad)

    img = Image.new("RGB", (size, size), (248, 250, 252))
    draw = ImageDraw.Draw(img)

    def xy(x: float, y: float) -> tuple[float, float]:
        u = (x - min_x) / span2 * (size - 1)
        v = (1.0 - (y - min_y) / span2) * (size - 1)
        return u, v

    for s in segs:
        a = (s["a"][0] * scale, s["a"][1] * scale)
        b = (s["b"][0] * scale, s["b"][1] * scale)
        draw.line([xy(*a), xy(*b)], fill=(30, 41, 59), width=2)
    out.parent.mkdir(parents=True, exist_ok=True)
    img.save(out, format="PNG")
    return True


def parse_dxf_to_manifest(dxf_path: Path, case_dir: Path | None = None) -> dict[str, Any]:
    try:
        import ezdxf  # type: ignore
    except ImportError as e:
        raise SystemExit(
            "缺少 ezdxf。请执行: pip install ezdxf\n" + str(e)
        ) from e

    doc = ezdxf.readfile(str(dxf_path))
    segs_raw, layers = extract_segments(doc)
    base_scale, unit_note = detect_scale_to_meters(doc)
    scale, scale_note = guess_scale_from_extents(segs_raw, base_scale)
    walls = filter_wall_segments(segs_raw)

    # Apply scale into meters in manifest
    wall_segs = []
    for i, s in enumerate(walls):
        wall_segs.append(
            {
                "id": f"wall-{i:04d}",
                "a": [s["a"][0] * scale, s["a"][1] * scale],
                "b": [s["b"][0] * scale, s["b"][1] * scale],
                "layer": s["layer"],
                "entity": s["entity"],
                "length": _dist(
                    (s["a"][0] * scale, s["a"][1] * scale),
                    (s["b"][0] * scale, s["b"][1] * scale),
                ),
            }
        )

    # Drop tiny noise
    wall_segs = [w for w in wall_segs if w["length"] >= 0.05]
    bb = bbox_of(
        [{"a": w["a"], "b": w["b"]} for w in wall_segs],
        1.0,
    ) if wall_segs else {
        "minX": 0, "minY": 0, "maxX": 1, "maxY": 1, "width": 1, "depth": 1
    }

    manifest: dict[str, Any] = {
        "schema": "cad2blender.manifest.v1",
        "source": str(dxf_path.name),
        "unit": "m",
        "scaleToMeters": scale,
        "unitNote": f"{unit_note}; {scale_note}",
        "layers": layers,
        "wallCount": len(wall_segs),
        "segmentCountRaw": len(segs_raw),
        "wallHeight": 3.0,
        "wallThickness": 0.2,
        "slabThickness": 0.2,
        "bbox": bb,
        "walls": wall_segs,
        "pass": "ingest",
    }

    if case_dir is not None:
        case_dir = Path(case_dir)
        reviews = case_dir / "reviews"
        reviews.mkdir(parents=True, exist_ok=True)
        out = reviews / "cad-manifest.json"
        out.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        # Preview for reference / cards
        preview = case_dir / "renders" / "cad-preview.png"
        render_preview_png(walls, scale, preview)
        ref = case_dir / "reference.png"
        if preview.is_file():
            try:
                import shutil

                shutil.copy2(preview, ref)
            except Exception:
                pass
        manifest["previewRel"] = "renders/cad-preview.png"
        out.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    return manifest


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="CAD2Blender: parse DXF → cad-manifest.json")
    p.add_argument("--dxf", required=True, help="Path to .dxf")
    p.add_argument("--case-dir", default="", help="Case directory to write reviews/")
    args = p.parse_args(argv)
    dxf = Path(args.dxf)
    if not dxf.is_file():
        print(f"DXF_MISSING {dxf}", file=sys.stderr)
        return 2
    case = Path(args.case_dir) if args.case_dir else None
    man = parse_dxf_to_manifest(dxf, case)
    print("CAD_PARSE_OK", man["wallCount"], "walls", "bbox", man["bbox"])
    print(json.dumps({"wallCount": man["wallCount"], "bbox": man["bbox"], "unitNote": man["unitNote"]}))
    return 0 if man["wallCount"] > 0 else 3


if __name__ == "__main__":
    raise SystemExit(main())

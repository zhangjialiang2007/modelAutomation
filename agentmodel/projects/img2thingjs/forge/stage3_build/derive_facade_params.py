#!/usr/bin/env python3
"""Derive per-face facade paint params from case reference images (Plan A).

Reads ``reference.png`` + ``references/*`` (and ``references.json`` viewpoints),
samples wall/glass colors and estimates window density. Writes
``reviews/facade-params.json`` for ``gen_facade_maps.py --params``.

Does **not** bake photos as albedo — only drives procedural punched-window maps
so each case/orientation stops looking like the same office-tower default.

Usage:
  python forge/stage3_build/derive_facade_params.py --workspace workspace/<case>
  python forge/stage3_build/derive_facade_params.py --workspace workspace/<case> --force
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path
from typing import Any

try:
    from PIL import Image
except ImportError as exc:  # pragma: no cover
    raise SystemExit("需要 Pillow：pip install pillow") from exc

ROOT = Path(__file__).resolve().parents[2]

# Fallback palette (matches gen_facade_maps defaults)
WALL = (216, 218, 223)
WALL2 = (197, 202, 208)
GLASS = (58, 69, 80)
GLASS2 = (70, 88, 105)
FRAME = (42, 48, 54)
MULL = (55, 62, 70)

FACE_KEYS = ("front", "rear", "left", "right")
VIEWPOINT_ALIASES = {
    "front": "front",
    "zheng": "front",
    "main": "front",
    "primary": "front",
    "iso": "front",
    "rear": "rear",
    "back": "rear",
    "hou": "rear",
    "left": "left",
    "zuo": "left",
    "right": "right",
    "you": "right",
    "side": "left",
    "ce": "left",
}


def clamp(n: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, n))


def avg_rgb(pixels: list[tuple[int, int, int]]) -> tuple[int, int, int] | None:
    if not pixels:
        return None
    n = len(pixels)
    r = sum(p[0] for p in pixels) // n
    g = sum(p[1] for p in pixels) // n
    b = sum(p[2] for p in pixels) // n
    return (r, g, b)


def shade(rgb: tuple[int, int, int], factor: float) -> tuple[int, int, int]:
    return tuple(int(clamp(c * factor, 0, 255)) for c in rgb)  # type: ignore[return-value]


def load_references(ws: Path) -> dict[str, Path]:
    """Map face -> image path using references.json when present."""
    faces: dict[str, Path] = {}
    meta_path = ws / "references.json"
    if meta_path.is_file():
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            for view in meta.get("views") or []:
                vp = str(view.get("viewpoint") or view.get("role") or "").lower()
                face = VIEWPOINT_ALIASES.get(vp)
                if not face:
                    continue
                rel = str(view.get("path") or view.get("file") or "")
                if not rel:
                    continue
                p = (ws / rel).resolve()
                if p.is_file() and face not in faces:
                    faces[face] = p
        except Exception:
            pass

    primary = ws / "reference.png"
    if primary.is_file() and "front" not in faces:
        faces["front"] = primary

    ref_dir = ws / "references"
    if ref_dir.is_dir():
        for p in sorted(ref_dir.iterdir()):
            if not p.is_file() or p.suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp"}:
                continue
            stem = p.stem.lower()
            for key, face in VIEWPOINT_ALIASES.items():
                if key in stem and face not in faces:
                    faces[face] = p
                    break

    # Fill missing faces from front/primary so every orientation has a source
    fallback = faces.get("front") or primary if primary.is_file() else None
    if fallback:
        for face in FACE_KEYS:
            faces.setdefault(face, fallback)
    return faces


def analyze_face(path: Path) -> dict[str, Any]:
    im = Image.open(path).convert("RGB")
    w, h = im.size
    # Focus on building body (skip sky / ground)
    box = (
        int(w * 0.18),
        int(h * 0.12),
        int(w * 0.82),
        int(h * 0.78),
    )
    _r = getattr(
        getattr(Image, "Resampling", None),
        "BILINEAR",
        getattr(Image, "BILINEAR", 2),
    )
    crop = im.crop(box).resize((160, 200), _r)
    pixels = list(crop.getdata())

    dark: list[tuple[int, int, int]] = []
    light: list[tuple[int, int, int]] = []
    for r, g, b in pixels:
        y = (r + g + b) / 3.0
        if y < 105:
            dark.append((r, g, b))
        elif y > 145:
            light.append((r, g, b))

    wall = avg_rgb(light) or WALL
    glass = avg_rgb(dark) or GLASS
    # Keep wall lighter than glass
    if sum(wall) < sum(glass) + 30:
        wall = tuple(int(clamp(c + 40, 0, 255)) for c in wall)  # type: ignore[assignment]
    wall2 = shade(wall, 0.90)
    glass2 = shade(glass, 1.12)
    frame = shade(glass, 0.55)
    mull = shade(glass, 0.72)

    # Edge energy → window density
    gray = crop.convert("L")
    gpx = list(gray.getdata())
    gw, gh = gray.size
    gx = 0.0
    gy = 0.0
    n = 0
    for y in range(gh):
        row = y * gw
        for x in range(gw - 1):
            gx += abs(gpx[row + x + 1] - gpx[row + x])
            n += 1
    for y in range(gh - 1):
        for x in range(gw):
            gy += abs(gpx[(y + 1) * gw + x] - gpx[y * gw + x])
    gx /= max(1, n)
    gy /= max(1, (gh - 1) * gw)

    glass_ratio = len(dark) / max(1, len(pixels))
    # Dense curtain wall → higher cols/rows
    cols = int(clamp(round(7 + gx * 1.8 + glass_ratio * 8), 6, 22))
    rows = int(clamp(round(9 + gy * 2.0 + glass_ratio * 10), 8, 24))
    if glass_ratio > 0.42:
        style = "curtain-wall"
        cols = max(cols, 12)
        rows = max(rows, 14)
        mullion = True
    elif glass_ratio < 0.22:
        style = "punched-window"
        cols = min(cols, 12)
        rows = min(rows, 14)
        mullion = False
    else:
        style = "banded"
        mullion = True

    podium_bays = int(clamp(round(cols * 0.75), 5, 16))

    return {
        "sourceImage": str(path.relative_to(path.parents[1]) if False else path.name),
        "sourcePath": str(path).replace("\\", "/"),
        "cols": cols,
        "rows": rows,
        "bays": podium_bays,
        "mullion": mullion,
        "styleHint": style,
        "glassRatio": round(glass_ratio, 3),
        "edgeX": round(gx, 2),
        "edgeY": round(gy, 2),
        "wall": list(wall),
        "wall2": list(wall2),
        "glass": list(glass),
        "glass2": list(glass2),
        "frame": list(frame),
        "mull": list(mull),
    }


def build_params(ws: Path) -> dict[str, Any]:
    faces_src = load_references(ws)
    if not faces_src:
        raise SystemExit(f"无参考图：{ws} 需要 reference.png 或 references/*")

    faces: dict[str, Any] = {}
    for face in FACE_KEYS:
        path = faces_src[face]
        analyzed = analyze_face(path)
        try:
            analyzed["sourceImage"] = str(path.relative_to(ws)).replace("\\", "/")
        except ValueError:
            analyzed["sourceImage"] = path.name
        analyzed["viewpoint"] = face
        faces[face] = analyzed

    front = faces["front"]
    params = {
        "schema": "img2thingjs.facade-params.v1",
        "version": 1,
        "generator": "forge/stage3_build/derive_facade_params.py",
        "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "note": "Reference-driven paint params for procedural maps — not photo albedo.",
        "faces": faces,
        "podium": {
            "front": {
                "bays": front["bays"],
                "wall": front["wall"],
                "wall2": front["wall2"],
                "glass": front["glass"],
                "glass2": front["glass2"],
                "frame": front["frame"],
                "mull": front["mull"],
            },
            "rear": {
                "bays": faces["rear"]["bays"],
                "wall": faces["rear"]["wall"],
                "wall2": faces["rear"]["wall2"],
                "glass": faces["rear"]["glass"],
                "glass2": faces["rear"]["glass2"],
                "frame": faces["rear"]["frame"],
                "mull": faces["rear"]["mull"],
            },
            "side": {
                "wall": faces["left"]["wall"],
                "wall2": faces["left"]["wall2"],
                "glass": faces["left"]["glass"],
                "glass2": faces["left"]["glass2"],
                "frame": faces["left"]["frame"],
                "mull": faces["left"]["mull"],
            },
        },
        "crown": {
            "cols": max(4, front["cols"] // 2),
            "rows": 2,
            "wall": front["wall"],
            "wall2": front["wall2"],
            "glass": front["glass"],
            "glass2": front["glass2"],
            "frame": front["frame"],
            "mull": front["mull"],
            "mullion": front["mullion"],
        },
    }
    return params


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--workspace", type=Path, required=True)
    p.add_argument(
        "--out",
        type=Path,
        default=None,
        help="default: <workspace>/reviews/facade-params.json",
    )
    p.add_argument("--force", action="store_true")
    p.add_argument("--json", action="store_true", help="print params JSON to stdout")
    args = p.parse_args(argv)

    ws = args.workspace.expanduser().resolve()
    if not ws.is_dir():
        raise SystemExit(f"workspace 不存在: {ws}")

    out = (args.out or (ws / "reviews" / "facade-params.json")).expanduser().resolve()
    if out.exists() and not args.force:
        raise SystemExit(f"已存在（传 --force 覆盖）: {out}")

    params = build_params(ws)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(params, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    summary = {
        "ok": True,
        "workspace": str(ws).replace("\\", "/"),
        "out": str(out).replace("\\", "/"),
        "faces": {
            k: {
                "cols": v["cols"],
                "rows": v["rows"],
                "styleHint": v["styleHint"],
                "wall": v["wall"],
                "glass": v["glass"],
                "sourceImage": v["sourceImage"],
            }
            for k, v in params["faces"].items()
        },
        "next": (
            "python forge/stage3_build/gen_facade_maps.py "
            f"--workspace {ws.name if False else 'workspace/' + ws.name} "
            f"--params {out.name if False else 'reviews/facade-params.json'} "
            "--force --write-manifest"
        ),
    }
    # Fix next hint with relative workspace path when under ROOT/workspace
    try:
        rel_ws = ws.relative_to(ROOT)
        summary["next"] = (
            "python forge/stage3_build/gen_facade_maps.py "
            f"--workspace {rel_ws.as_posix()} "
            f"--params {(out.relative_to(ws)).as_posix()} "
            "--force --write-manifest"
        )
    except ValueError:
        pass

    if args.json:
        print(json.dumps(params, ensure_ascii=False))
    else:
        print(json.dumps(summary, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

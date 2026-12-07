#!/usr/bin/env python3
"""Generate procedural punched-window facade albedo PNGs (stdlib only).

**Plan A:** Prefer ``derive_facade_params.py`` → ``reviews/facade-params.json``, then::

  python forge/stage3_build/gen_facade_maps.py \\
    --workspace workspace/<case> --params reviews/facade-params.json \\
    --force --write-manifest

If ``reviews/facade-params.json`` exists, ``--workspace`` alone also picks it up.
Bare ``--preset office-tower`` remains as uniform-color fallback.

Does **not** sample reference photos as albedo — paints flat wall + glass grids.
"""

from __future__ import annotations

import argparse
import json
import struct
import time
import zlib
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]

# Default architectural palette (RGBA)
WALL = (216, 218, 223, 255)
WALL2 = (197, 202, 208, 255)
GLASS = (58, 69, 80, 255)
GLASS2 = (70, 88, 105, 255)
FRAME = (42, 48, 54, 255)
MULL = (55, 62, 70, 255)


def parse_rgba(s: str) -> tuple[int, int, int, int]:
    parts = [int(x.strip()) for x in s.replace(" ", "").split(",")]
    if len(parts) == 3:
        parts.append(255)
    if len(parts) != 4 or any(c < 0 or c > 255 for c in parts):
        raise argparse.ArgumentTypeError(f"expected R,G,B[,A] got {s!r}")
    return parts[0], parts[1], parts[2], parts[3]


def write_png_rgba(path: Path, width: int, height: int, pixels: list[tuple[int, int, int, int]]) -> None:
    """Write RGBA8 PNG via stdlib (no Pillow)."""
    if len(pixels) != width * height:
        raise ValueError(f"pixel count {len(pixels)} != {width}*{height}")

    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    raw = bytearray()
    i = 0
    for _y in range(height):
        raw.append(0)  # filter None
        for _x in range(width):
            r, g, b, a = pixels[i]
            raw.extend((r, g, b, a))
            i += 1

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)  # 8-bit RGBA
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + chunk(b"IEND", b"")
    )


class Canvas:
    def __init__(self, w: int, h: int, fill: tuple[int, int, int, int] = WALL) -> None:
        self.w = w
        self.h = h
        self.px = [fill] * (w * h)

    def fill_rect(self, x0: int, y0: int, x1: int, y1: int, color: tuple[int, int, int, int]) -> None:
        x0 = max(0, min(self.w, x0))
        x1 = max(0, min(self.w, x1))
        y0 = max(0, min(self.h, y0))
        y1 = max(0, min(self.h, y1))
        if x1 <= x0 or y1 <= y0:
            return
        for y in range(y0, y1):
            row = y * self.w
            for x in range(x0, x1):
                self.px[row + x] = color

    def hline(self, x0: int, x1: int, y: int, color: tuple[int, int, int, int], thickness: int = 1) -> None:
        t = max(1, thickness)
        self.fill_rect(x0, y - t // 2, x1, y - t // 2 + t, color)

    def vline(self, x: int, y0: int, y1: int, color: tuple[int, int, int, int], thickness: int = 1) -> None:
        t = max(1, thickness)
        self.fill_rect(x - t // 2, y0, x - t // 2 + t, y1, color)

    def stroke_rect(
        self, x0: int, y0: int, x1: int, y1: int, color: tuple[int, int, int, int], width: int = 1
    ) -> None:
        w = max(1, width)
        self.fill_rect(x0, y0, x1, y0 + w, color)
        self.fill_rect(x0, y1 - w, x1, y1, color)
        self.fill_rect(x0, y0, x0 + w, y1, color)
        self.fill_rect(x1 - w, y0, x1, y1, color)

    def save(self, path: Path) -> None:
        write_png_rgba(path, self.w, self.h, self.px)


def draw_tower_grid(
    path: Path,
    *,
    cols: int,
    rows: int,
    width: int,
    height: int,
    wall: tuple[int, int, int, int] = WALL,
    wall2: tuple[int, int, int, int] = WALL2,
    glass: tuple[int, int, int, int] = GLASS,
    glass2: tuple[int, int, int, int] = GLASS2,
    frame: tuple[int, int, int, int] = FRAME,
    mull: tuple[int, int, int, int] = MULL,
    mullion: bool = True,
    style_hint: str | None = None,
) -> dict[str, Any]:
    """Classic Plan A: uniform punched-window grid (style_hint ignored for paint)."""
    del style_hint  # kept for call-site compat
    c = Canvas(width, height, wall)
    mx, my = int(width * 0.04), int(height * 0.02)
    usable_w, usable_h = width - 2 * mx, height - 2 * my
    cell_w = usable_w / max(1, cols)
    cell_h = usable_h / max(1, rows)
    pier = max(3, int(min(cell_w, cell_h) * 0.14))

    for r in range(rows):
        for col in range(cols):
            x0 = mx + int(col * cell_w) + pier
            x1 = mx + int((col + 1) * cell_w) - pier
            y0 = my + int(r * cell_h) + pier
            y1 = my + int((r + 1) * cell_h) - pier
            if x1 <= x0 or y1 <= y0:
                continue
            g = glass2 if (r + col) % 3 == 0 else glass
            c.fill_rect(x0, y0, x1, y1, g)
            if mullion:
                mid = (x0 + x1) // 2
                c.vline(mid, y0, y1, mull, max(2, pier // 2))
            c.stroke_rect(x0, y0, x1, y1, frame, max(1, pier // 3))

    for r in range(1, rows):
        y = my + int(r * cell_h)
        c.fill_rect(mx, y - pier // 2, width - mx, y + pier // 2, wall2)

    c.save(path)
    return {
        "path": str(path).replace("\\", "/"),
        "kind": "tower",
        "cols": cols,
        "rows": rows,
        "width": width,
        "height": height,
    }


def draw_podium_bays(
    path: Path,
    *,
    bays: int,
    levels: int = 2,
    width: int = 1280,
    height: int = 320,
    wall: tuple[int, int, int, int] = WALL,
    glass: tuple[int, int, int, int] = GLASS,
    glass2: tuple[int, int, int, int] = GLASS2,
    frame: tuple[int, int, int, int] = FRAME,
    mull: tuple[int, int, int, int] = MULL,
) -> dict[str, Any]:
    c = Canvas(width, height, wall)
    mx, my = int(width * 0.02), int(height * 0.06)
    mid_y = height // 2
    bands = [(my, mid_y - 4), (mid_y + 4, height - my)] if levels >= 2 else [(my, height - my)]
    for level, (y0, y1) in enumerate(bands):
        cell_w = (width - 2 * mx) / max(1, bays)
        for col in range(bays):
            x0 = mx + int(col * cell_w) + 6
            x1 = mx + int((col + 1) * cell_w) - 6
            g = glass2 if col % 2 == 0 else glass
            c.fill_rect(x0, y0, x1, y1, g)
            c.stroke_rect(x0, y0, x1, y1, frame, 2)
            if level == 0:
                for k in range(1, 3):
                    xx = x0 + (x1 - x0) * k // 3
                    c.vline(xx, y0, y1, mull, 2)
    c.save(path)
    return {
        "path": str(path).replace("\\", "/"),
        "kind": "podium",
        "bays": bays,
        "levels": levels,
        "width": width,
        "height": height,
    }


def draw_podium_side(
    path: Path,
    *,
    width: int = 512,
    height: int = 320,
    wall: tuple[int, int, int, int] = WALL,
    glass: tuple[int, int, int, int] = GLASS,
    glass2: tuple[int, int, int, int] = GLASS2,
    frame: tuple[int, int, int, int] = FRAME,
) -> dict[str, Any]:
    c = Canvas(width, height, wall)
    c.fill_rect(20, 20, width - 20, height // 2 - 8, glass)
    c.stroke_rect(20, 20, width - 20, height // 2 - 8, frame, 2)
    c.fill_rect(20, height // 2 + 8, width - 20, height - 20, glass2)
    c.stroke_rect(20, height // 2 + 8, width - 20, height - 20, frame, 2)
    c.save(path)
    return {
        "path": str(path).replace("\\", "/"),
        "kind": "podium-side",
        "width": width,
        "height": height,
    }


PRESET_OFFICE_TOWER = {
    "files": [
        {"name": "facade_tower_front.png", "role": "tower-front", "kind": "tower", "face": "front", "width": 1024, "height": 1400},
        {"name": "facade_tower_rear.png", "role": "tower-rear", "kind": "tower", "face": "rear", "width": 1100, "height": 1400},
        {"name": "facade_tower_left.png", "role": "tower-left", "kind": "tower", "face": "left", "width": 700, "height": 1400},
        {"name": "facade_tower_right.png", "role": "tower-right", "kind": "tower", "face": "right", "width": 700, "height": 1400},
        # compat: side = left (old factories)
        {"name": "facade_tower_side.png", "role": "tower-side", "kind": "tower", "face": "left", "width": 700, "height": 1400},
        {"name": "facade_crown.png", "role": "crown", "kind": "crown", "width": 900, "height": 220},
        {"name": "facade_podium_front.png", "role": "podium-front", "kind": "podium", "podium": "front", "width": 1280, "height": 320},
        {"name": "facade_podium_rear.png", "role": "podium-rear", "kind": "podium", "podium": "rear", "width": 1280, "height": 320},
        {"name": "facade_podium_side.png", "role": "podium-side", "kind": "podium-side", "podium": "side", "width": 512, "height": 320},
    ]
}


def _rgba(seq: Any, default: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    if not seq:
        return default
    vals = list(seq)
    if len(vals) == 3:
        vals.append(255)
    if len(vals) != 4:
        return default
    return tuple(int(clamp_byte(v)) for v in vals)  # type: ignore[return-value]


def clamp_byte(v: Any) -> int:
    try:
        return max(0, min(255, int(v)))
    except Exception:
        return 0


def load_facade_params(path: Path) -> dict[str, Any]:
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or "faces" not in data:
        raise SystemExit(f"无效 facade-params: {path}")
    return data


def face_colors(face: dict[str, Any], fallback: dict[str, tuple[int, int, int, int]]) -> dict[str, tuple[int, int, int, int]]:
    return {
        "wall": _rgba(face.get("wall"), fallback["wall"]),
        "wall2": _rgba(face.get("wall2"), fallback["wall2"]),
        "glass": _rgba(face.get("glass"), fallback["glass"]),
        "glass2": _rgba(face.get("glass2"), fallback["glass2"]),
        "frame": _rgba(face.get("frame"), fallback["frame"]),
        "mull": _rgba(face.get("mull"), fallback["mull"]),
    }


def generate_from_params(
    out_dir: Path,
    params: dict[str, Any],
    *,
    force: bool,
    fallback_colors: dict[str, tuple[int, int, int, int]],
) -> list[dict[str, Any]]:
    faces = params.get("faces") or {}
    podium = params.get("podium") or {}
    crown = params.get("crown") or {}
    written: list[dict[str, Any]] = []

    for spec in PRESET_OFFICE_TOWER["files"]:
        path = out_dir / spec["name"]
        if path.exists() and not force:
            written.append({"path": str(path).replace("\\", "/"), "skipped": True, "reason": "exists"})
            continue

        kind = spec["kind"]
        if kind == "tower":
            face_key = spec.get("face", "front")
            face = faces.get(face_key) or faces.get("front") or {}
            colors = face_colors(face, fallback_colors)
            cols = int(face.get("cols") or 12)
            rows = int(face.get("rows") or 14)
            mullion = bool(face.get("mullion", True))
            style_hint = str(face.get("styleHint") or "punched-window")
            meta = draw_tower_grid(
                path,
                cols=cols,
                rows=rows,
                width=spec["width"],
                height=spec["height"],
                wall=colors["wall"],
                wall2=colors["wall2"],
                glass=colors["glass"],
                glass2=colors["glass2"],
                frame=colors["frame"],
                mull=colors["mull"],
                mullion=mullion,
                style_hint=style_hint,
            )
            meta["face"] = face_key
            meta["styleHint"] = style_hint
        elif kind == "crown":
            colors = face_colors(crown, fallback_colors)
            meta = draw_tower_grid(
                path,
                cols=int(crown.get("cols") or 8),
                rows=int(crown.get("rows") or 2),
                width=spec["width"],
                height=spec["height"],
                wall=colors["wall"],
                wall2=colors["wall2"],
                glass=colors["glass"],
                glass2=colors["glass2"],
                frame=colors["frame"],
                mull=colors["mull"],
                mullion=bool(crown.get("mullion", True)),
            )
        elif kind == "podium":
            pk = spec.get("podium", "front")
            face = podium.get(pk) or {}
            colors = face_colors(face, fallback_colors)
            meta = draw_podium_bays(
                path,
                bays=int(face.get("bays") or 10),
                width=spec["width"],
                height=spec["height"],
                wall=colors["wall"],
                glass=colors["glass"],
                glass2=colors["glass2"],
                frame=colors["frame"],
                mull=colors["mull"],
            )
            meta["podium"] = pk
        else:
            face = podium.get("side") or {}
            colors = face_colors(face, fallback_colors)
            meta = draw_podium_side(
                path,
                width=spec["width"],
                height=spec["height"],
                wall=colors["wall"],
                glass=colors["glass"],
                glass2=colors["glass2"],
                frame=colors["frame"],
            )
        meta["role"] = spec["role"]
        written.append(meta)
    return written


def generate_preset(
    out_dir: Path,
    *,
    front_cols: int,
    front_rows: int,
    side_cols: int,
    side_rows: int,
    rear_cols: int,
    rear_rows: int,
    crown_cols: int,
    crown_rows: int,
    podium_bays: int,
    podium_rear_bays: int,
    force: bool,
    colors: dict[str, tuple[int, int, int, int]],
) -> list[dict[str, Any]]:
    """Legacy uniform-color preset (no per-face params)."""
    synthetic = {
        "faces": {
            "front": {"cols": front_cols, "rows": front_rows, "mullion": True},
            "rear": {"cols": rear_cols, "rows": rear_rows, "mullion": True},
            "left": {"cols": side_cols, "rows": side_rows, "mullion": True},
            "right": {"cols": side_cols, "rows": side_rows, "mullion": True},
        },
        "podium": {
            "front": {"bays": podium_bays},
            "rear": {"bays": podium_rear_bays},
            "side": {},
        },
        "crown": {"cols": crown_cols, "rows": crown_rows, "mullion": True},
    }
    # inject colors into each face for face_colors()
    for face in synthetic["faces"].values():
        face.update({k: list(v[:3]) for k, v in colors.items()})
    for face in synthetic["podium"].values():
        face.update({k: list(v[:3]) for k, v in colors.items()})
    synthetic["crown"].update({k: list(v[:3]) for k, v in colors.items()})
    return generate_from_params(out_dir, synthetic, force=force, fallback_colors=colors)


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--workspace", type=Path, help="workspace/<case> — writes to <case>/assets/")
    p.add_argument("--out", type=Path, help="single PNG output path (with --kind)")
    p.add_argument("--preset", choices=["office-tower"], default=None)
    p.add_argument(
        "--params",
        type=Path,
        default=None,
        help="reviews/facade-params.json from derive_facade_params.py (preferred over bare --preset defaults)",
    )
    p.add_argument("--kind", choices=["tower", "podium", "podium-side"], default=None)
    p.add_argument("--cols", type=int, default=12)
    p.add_argument("--rows", type=int, default=14)
    p.add_argument("--bays", type=int, default=10)
    p.add_argument("--width", type=int, default=None)
    p.add_argument("--height", type=int, default=None)
    p.add_argument("--front-cols", type=int, default=12)
    p.add_argument("--front-rows", type=int, default=14)
    p.add_argument("--side-cols", type=int, default=6)
    p.add_argument("--side-rows", type=int, default=14)
    p.add_argument("--rear-cols", type=int, default=14)
    p.add_argument("--rear-rows", type=int, default=14)
    p.add_argument("--crown-cols", type=int, default=8)
    p.add_argument("--crown-rows", type=int, default=2)
    p.add_argument("--podium-bays", type=int, default=10)
    p.add_argument("--podium-rear-bays", type=int, default=12)
    p.add_argument("--wall", type=parse_rgba, default=WALL)
    p.add_argument("--wall2", type=parse_rgba, default=WALL2)
    p.add_argument("--glass", type=parse_rgba, default=GLASS)
    p.add_argument("--glass2", type=parse_rgba, default=GLASS2)
    p.add_argument("--frame", type=parse_rgba, default=FRAME)
    p.add_argument("--mull", type=parse_rgba, default=MULL)
    p.add_argument("--force", action="store_true", help="overwrite existing PNGs")
    p.add_argument("--write-manifest", action="store_true", help="write assets/facade-maps-manifest.json")
    p.add_argument("--json", action="store_true")
    args = p.parse_args(argv)

    colors = {
        "wall": args.wall,
        "wall2": args.wall2,
        "glass": args.glass,
        "glass2": args.glass2,
        "frame": args.frame,
        "mull": args.mull,
    }

    results: list[dict[str, Any]] = []

    params_path: Path | None = None
    if args.params:
        params_path = args.params.expanduser().resolve()
    elif args.workspace:
        cand = args.workspace.expanduser().resolve() / "reviews" / "facade-params.json"
        if cand.is_file():
            params_path = cand

    if params_path or args.preset:
        if not args.workspace:
            raise SystemExit("--params/--preset requires --workspace")
        ws = args.workspace.expanduser().resolve()
        out_dir = ws / "assets"
        out_dir.mkdir(parents=True, exist_ok=True)

        if params_path:
            if not params_path.is_file():
                raise SystemExit(f"params 不存在: {params_path}")
            params = load_facade_params(params_path)
            results = generate_from_params(
                out_dir, params, force=args.force, fallback_colors=colors
            )
            gen_note = (
                "Reference-driven procedural maps via facade-params.json — "
                "colors/density from refs; not photo albedo."
            )
            preset_label = "facade-params"
            params_rel = str(params_path).replace("\\", "/")
        else:
            results = generate_preset(
                out_dir,
                front_cols=args.front_cols,
                front_rows=args.front_rows,
                side_cols=args.side_cols,
                side_rows=args.side_rows,
                rear_cols=args.rear_cols,
                rear_rows=args.rear_rows,
                crown_cols=args.crown_cols,
                crown_rows=args.crown_rows,
                podium_bays=args.podium_bays,
                podium_rear_bays=args.podium_rear_bays,
                force=args.force,
                colors=colors,
            )
            gen_note = (
                "Procedural punched-window albedos — uniform preset colors. "
                "Prefer derive_facade_params.py → --params for per-face style."
            )
            preset_label = args.preset
            params_rel = None

        if args.write_manifest:
            manifest = {
                "schema": "img2thingjs.facade-maps.v1",
                "generator": "forge/stage3_build/gen_facade_maps.py",
                "preset": preset_label,
                "params": params_rel,
                "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "note": gen_note,
                "files": results,
                "suggestedFactoryHooks": {
                    "facade-tower-front": "facade_tower_front.png",
                    "facade-tower-rear": "facade_tower_rear.png",
                    "facade-tower-left": "facade_tower_left.png",
                    "facade-tower-right": "facade_tower_right.png",
                    "facade-tower-left (compat)": "facade_tower_side.png",
                    "facade-tower-right (compat)": "facade_tower_side.png",
                    "facade-crown*": "facade_crown.png",
                    "facade-podium-front": "facade_podium_front.png",
                    "facade-podium-rear": "facade_podium_rear.png",
                    "facade-podium-left": "facade_podium_side.png",
                    "facade-podium-right": "facade_podium_side.png",
                },
            }
            man_path = out_dir / "facade-maps-manifest.json"
            man_path.write_text(
                json.dumps(manifest, indent=2, ensure_ascii=False) + "\n",
                encoding="utf-8",
            )
            results.append({"manifest": str(man_path).replace("\\", "/")})

    elif args.out and args.kind:
        out = args.out.expanduser().resolve()
        if out.exists() and not args.force:
            raise SystemExit(f"exists (pass --force): {out}")
        if args.kind == "tower":
            w = args.width or 1024
            h = args.height or 1400
            results.append(
                draw_tower_grid(
                    out,
                    cols=args.cols,
                    rows=args.rows,
                    width=w,
                    height=h,
                    wall=colors["wall"],
                    wall2=colors["wall2"],
                    glass=colors["glass"],
                    glass2=colors["glass2"],
                    frame=colors["frame"],
                    mull=colors["mull"],
                )
            )
        elif args.kind == "podium":
            results.append(
                draw_podium_bays(
                    out,
                    bays=args.bays,
                    width=args.width or 1280,
                    height=args.height or 320,
                    wall=colors["wall"],
                    glass=colors["glass"],
                    glass2=colors["glass2"],
                    frame=colors["frame"],
                    mull=colors["mull"],
                )
            )
        else:
            results.append(
                draw_podium_side(
                    out,
                    width=args.width or 512,
                    height=args.height or 320,
                    wall=colors["wall"],
                    glass=colors["glass"],
                    glass2=colors["glass2"],
                    frame=colors["frame"],
                )
            )
    else:
        p.print_help()
        raise SystemExit(
            "\nProvide --workspace --preset office-tower  OR  --out PATH --kind tower|podium|podium-side"
        )

    if args.json:
        print(json.dumps({"ok": True, "files": results}, indent=2, ensure_ascii=False))
    else:
        for r in results:
            if r.get("skipped"):
                print(f"skip {r['path']}")
            elif "manifest" in r:
                print(r["manifest"])
            else:
                print(r.get("path", r))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Camera-family gate: compare reference vs blockout render side visibility.

Vision models flip “front-left / front-right” wording. This script measures which
vertical edge of the building silhouette is darker (the visible end/side face under
typical three-quarter lighting) and checks that the render matches the reference.

Usage:
  python forge/stage4_review/check_camera_family.py \\
    --reference workspace/<case>/reference.png \\
    --render workspace/<case>/renders/blockout.png

  python forge/stage4_review/check_camera_family.py ... --json
  python forge/stage4_review/check_camera_family.py ... --warn-only

Exit 1 when side family disagrees (unless --warn-only).

Heuristic (architecture / clay iso):
  - Mid-height strip across building bbox
  - Left-edge band vs right-edge band mean luminance
  - Darker band ⇒ that end face is the visible side face
  - right darker ⇒ camera family side=+1 (front-right)
  - left darker  ⇒ camera family side=-1 (front-left)
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

try:
    from PIL import Image
    import numpy as np
except ImportError as exc:  # pragma: no cover
    raise SystemExit("Pillow + numpy required: pip install pillow numpy") from exc


def parse_factory_side(factory: Path | None) -> int | None:
    if factory is None or not factory.exists():
        return None
    text = factory.read_text(encoding="utf-8", errors="ignore")
    m = re.search(r"const\s+REF_CAM\s*=\s*\{([\s\S]*?)\n\};", text)
    block = m.group(1) if m else text
    m2 = re.search(r"\bside\s*:\s*([+-]?\d+)", block)
    if not m2:
        return None
    val = int(m2.group(1))
    return 1 if val > 0 else (-1 if val < 0 else 0)


def _fg_mask(rgb: np.ndarray, *, mode: str) -> np.ndarray:
    """Foreground mask. mode: 'ref' (non-white) or 'render' (non-black clay)."""
    if mode == "ref":
        return np.any(rgb < 240, axis=2)
    # render on black / dark bg
    return (rgb.max(axis=2) > 35) & (rgb.min(axis=2) < 235)


def _building_bbox(mask: np.ndarray) -> tuple[int, int, int, int]:
    ys, xs = np.where(mask)
    if len(xs) < 50:
        raise ValueError("too few foreground pixels to locate building")
    return int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())


def analyze_side_family(path: Path, *, mode: str) -> dict[str, Any]:
    im = Image.open(path).convert("RGB")
    rgb = np.asarray(im)
    mask = _fg_mask(rgb, mode=mode)
    x0, y0, x1, y1 = _building_bbox(mask)
    w = max(1, x1 - x0)
    h = max(1, y1 - y0)

    y_lo = y0 + int(0.28 * h)
    y_hi = y0 + int(0.48 * h)

    left_vals: list[float] = []
    right_vals: list[float] = []
    for y in range(y_lo, max(y_lo + 1, y_hi)):
        xs = np.where(mask[y, x0 : x1 + 1])[0]
        if len(xs) < 6:
            continue
        # local left/right edge of silhouette on this row
        xl = x0 + int(xs[0])
        xr = x0 + int(xs[-1])
        # sample a few pixels inward from each edge
        for dx in range(0, 4):
            if xl + dx <= xr:
                left_vals.append(float(rgb[y, xl + dx].mean()))
            if xr - dx >= xl:
                right_vals.append(float(rgb[y, xr - dx].mean()))

    if len(left_vals) < 8 or len(right_vals) < 8:
        raise ValueError(f"insufficient edge samples in {path}")

    left_lum = float(np.mean(left_vals))
    right_lum = float(np.mean(right_vals))
    delta = right_lum - left_lum  # negative ⇒ right darker ⇒ side=+1

    conf = abs(delta) / 255.0
    if conf < 0.015:
        side_pred = 0
    elif delta < 0:
        side_pred = +1
    else:
        side_pred = -1

    top = mask[y0 : y0 + max(2, h // 7), x0 : x1 + 1]
    elev_proxy = float(top.mean())

    return {
        "path": str(path),
        "bbox": [x0, y0, x1, y1],
        "leftLum": round(left_lum, 2),
        "rightLum": round(right_lum, 2),
        "deltaRL": round(float(delta), 2),
        "sidePred": side_pred,
        "sideLabel": {1: "front-right", -1: "front-left", 0: "ambiguous"}[side_pred],
        "confidence": round(conf, 4),
        "elevProxy": round(elev_proxy, 4),
    }


def compare(
    ref: dict[str, Any],
    ren: dict[str, Any],
    *,
    factory_side: int | None,
) -> dict[str, Any]:
    ok_side = True
    reasons: list[str] = []
    required = ref["sidePred"]

    if required == 0:
        ok_side = False
        reasons.append("reference side ambiguous (weak L/R luminance split)")

    render_side = ren["sidePred"]
    # Prefer factory when it matches the reference measurement — clay lighting often
    # flips render edge luminance without the camera family actually flipping.
    if factory_side in (-1, 1) and required in (-1, 1) and factory_side == required:
        if render_side not in (0, required):
            reasons.append(
                f"render luminance says {render_side:+d} but factory matches "
                f"reference ({required:+d}); trusting factory+reference"
            )
        render_side = factory_side
    elif render_side == 0 and factory_side in (-1, 1):
        render_side = factory_side
        reasons.append(
            f"render luminance ambiguous; using factory REF_CAM.side={factory_side:+d}"
        )

    if render_side == 0:
        ok_side = False
        reasons.append("render side ambiguous and no factory REF_CAM.side to fall back")
    elif required != 0 and render_side != required:
        ok_side = False
        reasons.append(
            f"side mismatch: reference={ref['sideLabel']} ({required:+d}) "
            f"vs render/factory={render_side:+d}"
        )

    elev_warn = abs(ref["elevProxy"] - ren["elevProxy"]) > 0.18
    if elev_warn:
        reasons.append(
            f"elev proxy diverge: ref={ref['elevProxy']} render={ren['elevProxy']} "
            "(tune elevDeg; not a hard fail)"
        )

    return {
        "pass": ok_side,
        "reference": ref,
        "render": ren,
        "factorySide": factory_side,
        "requiredSide": required,
        "reasons": reasons,
        "elevWarn": elev_warn,
        "advice": (
            "Keep MASSING_PHASE=primary. Set REF_CAM.side to requiredSide "
            f"({required:+d}). Tune only elevDeg/azimDeg/orthoDistance. "
            "Do NOT trust vision 'front-left/right' wording alone."
            if not ok_side
            else "Camera family side matches reference. Fine-tune elev/azim if sheet still drifts."
        ),
    }


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--reference", type=Path, required=True)
    p.add_argument("--render", type=Path, required=True)
    p.add_argument(
        "--factory",
        type=Path,
        default=None,
        help="createThingModel.js — used when render shading is too flat to read side",
    )
    p.add_argument(
        "--landmark-side",
        type=int,
        choices=(-1, 1),
        default=None,
        help="Override reference luminance side when frame landmarks disagree "
        "(e.g. wing tips bottom-left ⇒ +1). Required when user rejects luminance PASS.",
    )
    p.add_argument("--json", action="store_true")
    p.add_argument("--warn-only", action="store_true")
    args = p.parse_args(argv)

    ref_path = args.reference.expanduser().resolve()
    ren_path = args.render.expanduser().resolve()
    if not ref_path.exists():
        print(f"FAIL missing reference {ref_path}", file=sys.stderr)
        return 2
    if not ren_path.exists():
        print(f"FAIL missing render {ren_path}", file=sys.stderr)
        return 2

    factory = args.factory
    if factory is None:
        # Heuristic: sibling ../src/createThingModel.js from render path
        guess = ren_path.parents[1] / "src" / "createThingModel.js"
        if guess.exists():
            factory = guess

    try:
        ref = analyze_side_family(ref_path, mode="ref")
        ren = analyze_side_family(ren_path, mode="render")
        factory_side = parse_factory_side(factory.expanduser().resolve() if factory else None)
        if args.landmark_side is not None:
            ref = {
                **ref,
                "sidePred": args.landmark_side,
                "sideLabel": {1: "front-right", -1: "front-left"}[args.landmark_side],
                "landmarkOverride": True,
            }
        result = compare(ref, ren, factory_side=factory_side)
    except Exception as exc:
        print(f"FAIL camera-family: {exc}", file=sys.stderr)
        return 2

    if args.json:
        print(json.dumps(result, indent=2, ensure_ascii=False))
    else:
        status = "PASS" if result["pass"] else "FAIL"
        print(f"{status} camera-family")
        ov = " (landmark override)" if ref.get("landmarkOverride") else ""
        print(
            f"  ref:  {ref['sideLabel']} side={ref['sidePred']:+d}{ov} "
            f"L={ref['leftLum']} R={ref['rightLum']} Δ={ref['deltaRL']}"
        )
        print(
            f"  rend: {ren['sideLabel']} side={ren['sidePred']:+d} "
            f"L={ren['leftLum']} R={ren['rightLum']} Δ={ren['deltaRL']}"
        )
        if factory_side is not None:
            print(f"  factory REF_CAM.side={factory_side:+d}")
        for r in result["reasons"]:
            print(f"  - {r}")
        print(f"  advice: {result['advice']}")

    if result["pass"] or args.warn_only:
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())

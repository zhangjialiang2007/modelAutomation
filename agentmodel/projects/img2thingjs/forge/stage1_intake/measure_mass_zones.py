#!/usr/bin/env python3
"""Measure primary mass zones on full reference/render images (no crop files).

Each zone is a normalized rectangle on the **full** image (name:x,y,w,h in zones.json).
Foreground silhouette inside each rect yields screen H/W, center, tower-local endDH.
Use the same rects on reference.png and blockout.png for zoneGate comparison.

Usage:
  python forge/stage1_intake/measure_mass_zones.py \\
    --zones workspace/<case>/mass-zones/zones.json \\
    --reference workspace/<case>/reference.png \\
    --render workspace/<case>/renders/blockout.png \\
    --out workspace/<case>/mass-zones/mass-contract.json

Optional --overlay-dir writes full-image overlay PNGs (not crops).
Do **not** run build_detail_inventory.py for this workflow.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

try:
    from PIL import Image, ImageDraw
    import numpy as np
except ImportError as exc:  # pragma: no cover
    raise SystemExit("Pillow + numpy required") from exc


def _fg_mask(rgb: np.ndarray, *, mode: str, color_hint: str | None = None) -> np.ndarray:
    if mode == "ref":
        mask = np.any(rgb < 228, axis=2)
        mask[:2, :] = False
        mask[-2:, :] = False
        mask[:, :2] = False
        mask[:, -2:] = False
        if color_hint == "glass":
            r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
            glass = (b > 95) & (b > r + 8) & (g > r + 2) & (rgb.max(axis=2) > 40)
            mask = mask & glass
        return mask
    mask = (rgb.max(axis=2) > 35) & (rgb.min(axis=2) < 235)
    if color_hint == "glass":
        r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
        glass = (b > 80) & (b > r + 6) & (g > r) & (rgb.max(axis=2) > 40)
        mask = mask & glass
    return mask


def _zone_rect(img_w: int, img_h: int, region: dict[str, float]) -> tuple[int, int, int, int]:
    x0 = int(region["x"] * img_w)
    y0 = int(region["y"] * img_h)
    x1 = min(img_w, x0 + max(1, int(region["width"] * img_w)))
    y1 = min(img_h, y0 + max(1, int(region["height"] * img_h)))
    return x0, y0, x1, y1


def measure_zone(
    rgb: np.ndarray,
    region: dict[str, float],
    *,
    zone_id: str,
    mode: str,
    color_hint: str | None = None,
) -> dict[str, Any]:
    h_img, w_img = rgb.shape[:2]
    mask = _fg_mask(rgb, mode=mode, color_hint=color_hint)
    zx0, zy0, zx1, zy1 = _zone_rect(w_img, h_img, region)
    zm = mask[zy0:zy1, zx0:zx1]
    ys, xs = np.where(zm)
    if len(xs) < 40:
        raise ValueError(f"zone {zone_id!r}: too few foreground pixels")
    lx0, lx1 = int(xs.min()), int(xs.max())
    ly0, ly1 = int(ys.min()), int(ys.max())
    bw = max(1, lx1 - lx0)
    bh = max(1, ly1 - ly0)
    cx = zx0 + (lx0 + lx1) / 2.0
    cy = zy0 + (ly0 + ly1) / 2.0

    # Tower-local end split: luminance step on mid row inside zone fg only.
    end_dh = None
    y_mid = ly0 + int(0.34 * bh)
    row_xs = np.where(zm[y_mid])[0]
    if len(row_xs) >= 8:
        left = int(row_xs[0])
        right = int(row_xs[-1])
        lum = rgb[zy0 + y_mid, zx0 : zx1].mean(axis=1)
        left_face = float(np.mean(lum[left : left + max(4, bw // 12)]))
        crease = right
        run = 0
        for x in range(left + 6, right - 6):
            if abs(float(lum[x]) - left_face) > 8.0:
                run += 1
                if run >= 3:
                    crease = x - 2
                    break
            else:
                run = 0
        front_w = max(1, crease - left)
        end_w = max(1, right - crease)
        col = np.where(zm[:, lx0 : lx1 + 1])[0]
        height = int(col.max() - col.min()) if len(col) else bh
        end_dh = round(float(end_w) / float(max(height, 1)), 4)

    return {
        "zoneId": zone_id,
        "region": region,
        "pixelBox": [zx0 + lx0, zy0 + ly0, zx0 + lx1, zy0 + ly1],
        "widthPx": bw,
        "heightPx": bh,
        "frontHW": round(float(bh) / float(bw), 4),
        "endDH": end_dh,
        "centerPx": [round(cx, 2), round(cy, 2)],
        "centerNorm": [round(cx / w_img, 4), round(cy / h_img, 4)],
    }


def measure_image(path: Path, zones: list[dict[str, Any]], *, mode: str) -> dict[str, Any]:
    im = Image.open(path).convert("RGB")
    rgb = np.asarray(im)
    out: dict[str, Any] = {"path": str(path), "mode": mode, "size": [im.width, im.height], "zones": {}}
    for z in zones:
        zid = str(z["id"])
        hint = z.get("colorHint")
        out["zones"][zid] = measure_zone(
            rgb, z["region"], zone_id=zid, mode=mode, color_hint=hint if hint else None
        )
    if "compound" in out["zones"]:
        c = out["zones"]["compound"]
        cx, cy = c["centerNorm"]
        for zid, zd in out["zones"].items():
            if zid == "compound":
                continue
            zd["offsetFromCompound"] = [
                round(zd["centerNorm"][0] - cx, 4),
                round(zd["centerNorm"][1] - cy, 4),
            ]
    return out


def derive_contract(ref: dict[str, Any], *, main_h: float = 42.0, world_span: float = 50.0) -> dict[str, Any]:
    tower = ref["zones"]["tower"]
    wing = ref["zones"]["wing"]
    compound = ref["zones"].get("compound") or tower

    annex_h = round(wing["heightPx"] / max(tower["heightPx"], 1), 4)
    annex_w = round(wing["widthPx"] / max(tower["widthPx"], 1), 4)
    annex_d = round(min(0.92, max(0.65, wing["widthPx"] / max(wing["heightPx"], 1) * 0.22)), 4)

    front_hw = tower["frontHW"]
    end_dh = tower.get("endDH") or 0.32
    main_w = round(main_h / front_hw, 2)
    main_d = round(main_h * end_dh, 2)

    t_off = tower.get("offsetFromCompound", [0.0, 0.0])
    w_off = wing.get("offsetFromCompound", [0.0, 0.0])

    tower_cx = round(t_off[0] * world_span, 2)
    tower_cz = round(t_off[1] * world_span * 0.92, 2)
    pav_front_proud = round(max(1.5, (w_off[1] - t_off[1]) * world_span * 0.55), 2)
    corner_overlap = round(max(1.2, (w_off[0] - t_off[0]) * world_span * 0.35), 2)

    note = (
        f"zone-measure: tower crop H/W={tower['heightPx']}/{tower['widthPx']}→frontHW={front_hw}; "
        f"wing/tower H={annex_h:.2f} W={annex_w:.2f}; tower endDH={end_dh}; "
        f"layout offsets wing−tower norm ({w_off[0]-t_off[0]:+.3f},{w_off[1]-t_off[1]:+.3f})"
    )

    return {
        "proportionContract": {
            "frontHW": front_hw,
            "endDH": end_dh,
            "planKind": "slab",
            "planAspect": round(main_w / max(main_d, 0.01), 3),
            "annexVsMain": {
                "H": annex_h,
                "W": annex_w,
                "D": annex_d,
                "jointKind": "side-l",
                "joint": "zone-traced side-l; tower + wing crops on reference.png",
                "note": note,
            },
            "measureMethod": "mass-zones",
        },
        "layoutContract": {
            "jointKind": "side-l",
            "mainAnchor": {"towerCx": tower_cx, "towerCz": tower_cz},
            "pavFrontProud": pav_front_proud,
            "cornerOverlap": corner_overlap,
            "orientation": "tower −X/−Z; wing +X/+Z; zone centers from compound",
            "jointNote": note,
        },
        "derivedEXT": {
            "jointKind": "side-l",
            "mainW": main_w,
            "mainH": main_h,
            "mainD": main_d,
            "pavW": round(main_w * annex_w, 2),
            "pavH": round(main_h * annex_h, 2),
            "pavD": round(main_d * annex_d, 2),
            "pavFrontProud": pav_front_proud,
            "cornerOverlap": corner_overlap,
            "towerCx": tower_cx,
            "towerCz": tower_cz,
        },
    }


def zone_pass(ref_z: dict[str, Any], ren_z: dict[str, Any], *, tol: float = 0.22) -> dict[str, Any]:
    checks = {}
    ok = True
    for key in ("frontHW",):
        if key not in ref_z or key not in ren_z:
            continue
        err = abs(ren_z[key] - ref_z[key]) / max(abs(ref_z[key]), 1e-6)
        checks[key] = {"ref": ref_z[key], "render": ren_z[key], "relErr": round(err, 3), "pass": err <= tol}
        ok = ok and checks[key]["pass"]
    for key in ("widthPx", "heightPx"):
        err = abs(ren_z[key] - ref_z[key]) / max(ref_z[key], 1)
        checks[key] = {"ref": ref_z[key], "render": ren_z[key], "relErr": round(err, 3), "pass": err <= tol}
        ok = ok and checks[key]["pass"]
    off_ref = ref_z.get("offsetFromCompound", [0, 0])
    off_ren = ren_z.get("offsetFromCompound", [0, 0])
    off_err = ((off_ren[0] - off_ref[0]) ** 2 + (off_ren[1] - off_ref[1]) ** 2) ** 0.5
    checks["placement"] = {"ref": off_ref, "render": off_ren, "normDist": round(off_err, 3), "pass": off_err <= 0.08}
    ok = ok and checks["placement"]["pass"]
    return {"pass": ok, "checks": checks}


def draw_overlay(path: Path, zones: list[dict[str, Any]], measured: dict[str, Any], out: Path) -> None:
    im = Image.open(path).convert("RGB")
    draw = ImageDraw.Draw(im)
    colors = {"tower": "#FF4444", "wing": "#44AAFF", "compound": "#FFD044"}
    for z in zones:
        zid = z["id"]
        m = measured["zones"][zid]
        box = m["pixelBox"]
        color = colors.get(zid, "#FFFFFF")
        draw.rectangle(box, outline=color, width=2)
        draw.text((box[0] + 4, box[1] + 4), f"{zid} H/W={m['frontHW']:.2f}", fill=color)
    out.parent.mkdir(parents=True, exist_ok=True)
    im.save(out)


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--zones", type=Path, required=True)
    p.add_argument("--reference", type=Path, required=True)
    p.add_argument("--render", type=Path, default=None)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--overlay-dir", type=Path, default=None)
    p.add_argument("--main-h", type=float, default=42.0)
    p.add_argument("--world-span", type=float, default=50.0)
    args = p.parse_args(argv)

    zones_doc = json.loads(args.zones.read_text(encoding="utf-8"))
    zones = zones_doc["zones"]
    ref = measure_image(args.reference, zones, mode="ref")
    payload: dict[str, Any] = {
        "schema": "img2thingjs.mass-zones.v1",
        "zonesFile": str(args.zones),
        "reference": ref,
        "contracts": derive_contract(ref, main_h=args.main_h, world_span=args.world_span),
    }

    if args.render and args.render.exists():
        ren = measure_image(args.render, zones, mode="render")
        payload["render"] = ren
        gate = {}
        for zid in ("tower", "wing"):
            if zid in ref["zones"] and zid in ren["zones"]:
                gate[zid] = zone_pass(ref["zones"][zid], ren["zones"][zid])
        payload["zoneGate"] = gate
        payload["zoneGatePass"] = all(v.get("pass") for v in gate.values())

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    overlay_dir = args.overlay_dir or args.out.parent
    draw_overlay(args.reference, zones, ref, overlay_dir / "overlay-reference-zones.png")
    if args.render and args.render.exists():
        draw_overlay(args.render, zones, payload["render"], overlay_dir / "overlay-render-zones.png")

    print(args.out)
    if payload.get("zoneGatePass") is not None:
        print("zoneGatePass", payload["zoneGatePass"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Proportion contract gate: frontHW / endDH / annexVsMain / plan aspect / joint.

Enforces the skill **Measured proportion loop** + **Annex / podium global ratios**
as a hard script (same role as check_camera_family for viewpoint).

Agents must NOT claim blockout proportions OK while this FAILs.

Usage:
  python forge/stage4_review/check_proportion_contract.py \\
    --reference workspace/<case>/reference.png \\
    --render workspace/<case>/renders/blockout.png \\
    --factory workspace/<case>/src/createThingModel.js \\
    --spec workspace/<case>/object-sculpt-spec.json

  python forge/stage4_review/check_proportion_contract.py ... --json
  python forge/stage4_review/check_proportion_contract.py ... --warn-only

Exit 1 when any hard check fails (unless --warn-only).

What it checks
--------------
1. **Screen frontHW** — main-mass height / front-face width on ref vs render
   (roof-kink crease splits front vs end). Relative error vs reference.
2. **Screen endDH** — visible end-face width / height. Softened when the
   reference (or render) is right-edge cropped.
3. **World plan aspect** — factory ``mainW/mainD``. Near-square plan FAILs when
   the reference screen face suggests a thin slab (front span ≫ end span), or
   when ``proportionContract.planAspect`` / ``planKind: slab`` is set.
4. **annexVsMain (factory EXT)** — ``pavH/W/D ÷ main*`` vs contract (spec or
   factory header JSON); always FAIL if ``pavD > mainD``.
5. **Joint gate (kind-specific)** — never default to front-podium ``0.55``.
   Read ``annexVsMain.jointKind`` (or infer from ``joint``). Only
   ``front-podium`` FAILs ``proud/pavD < 0.55``. ``side-l`` FAILs the
   opposite (front-stack). Missing kind is a soft note, not a hard 0.55.

Tolerances are intentionally loose enough for iso foreshortening noise, but
tight enough to catch needle↔cube thrash and over-tall pavilions.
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


# Defaults (skill: match sheet; allow iso noise)
TOL_FRONT_HW = 0.20          # relative |rend-ref|/ref
TOL_END_DH = 0.28            # relative; often noisier / crop-sensitive
TOL_ANNEX_ABS = 0.05         # absolute on H/W/D ratios vs contract
MIN_SLAB_WD = 1.55           # world mainW/mainD when planKind=slab or auto-slab
AUTO_SLAB_SCREEN_FE = 1.25   # ref frontW/endW above this ⇒ expect slab plan
NEAR_SQUARE_WD = 1.25        # world W/D below this is "near square"
FRONT_PROJ_MIN = 0.55        # pavFrontProud / pavD — ONLY jointKind=front-podium
SIDE_L_PROUD_MAX = 0.40      # side-l: above this the annex hides main +Z (front-stack)

JOINT_KIND_ALIASES = {
    "front-podium": "front-podium",
    "frontpodium": "front-podium",
    "podium": "front-podium",
    "side-l": "side-l",
    "sidel": "side-l",
    "side-by-side": "side-l",
    "side-by-side-l": "side-l",
    "l-plan": "side-l",
    "lplan": "side-l",
    "side-pier": "side-pier",
    "sidepier": "side-pier",
    "pier": "side-pier",
    "t-plan": "t-plan",
    "tplan": "t-plan",
    "none": "none",
    "n/a": "none",
    "na": "none",
}


def _fg_mask(rgb: np.ndarray, *, mode: str) -> np.ndarray:
    if mode == "ref":
        # <240 catches JPEG/PNG near-white fringe on the frame edge and
        # inflates endW / rightCropped (this case: lum≈230 1px right border).
        mask = np.any(rgb < 228, axis=2)
        mask[:2, :] = False
        mask[-2:, :] = False
        mask[:, :2] = False
        mask[:, -2:] = False
        return mask
    return (rgb.max(axis=2) > 35) & (rgb.min(axis=2) < 235)


def _bbox(mask: np.ndarray) -> tuple[int, int, int, int]:
    ys, xs = np.where(mask)
    if len(xs) < 50:
        raise ValueError("too few foreground pixels to locate building")
    return int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())


def parse_factory_ext(factory: Path | None) -> dict[str, float]:
    """Parse numeric keys from ``const EXT = { ... };``."""
    if factory is None or not factory.exists():
        return {}
    text = factory.read_text(encoding="utf-8", errors="ignore")
    m = re.search(r"const\s+EXT\s*=\s*\{([\s\S]*?)\n\};", text)
    if not m:
        return {}
    block = m.group(1)
    out: dict[str, float] = {}
    for key in (
        "mainW", "mainD", "mainH",
        "pavW", "pavD", "pavH",
        "wingW", "wingD", "wingH",
        "pavFrontProud", "pavLeftOverhang",
        "sitePad",
    ):
        km = re.search(rf"\b{key}\s*:\s*([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)", block)
        if km:
            out[key] = float(km.group(1))
    return out


def normalize_joint_kind(raw: str | None) -> str | None:
    if raw is None:
        return None
    key = str(raw).strip().lower().replace("_", "-")
    key = re.sub(r"[\s]+", "-", key)
    key = re.sub(r"-+", "-", key)
    return JOINT_KIND_ALIASES.get(key)


def infer_joint_kind(joint: str) -> str | None:
    """Infer kind from a free-text ``joint`` sentence. Negation wins."""
    t = (joint or "").lower()
    if not t.strip():
        return None
    if re.search(r"\bnot\b.{0,32}front[-\s]?podium", t):
        if re.search(r"side[-\s]?pier", t):
            return "side-pier"
        return "side-l"
    if re.search(r"front[-\s]?podium", t):
        return "front-podium"
    if re.search(r"side[-\s]?pier", t):
        return "side-pier"
    if re.search(r"side[-\s]?by[-\s]?side|side[-\s]?l\b|\bwx0\b", t):
        return "side-l"
    if re.search(r"\bt[-\s]?plan\b", t):
        return "t-plan"
    return None


def resolve_joint_kind(
    contract: dict[str, Any],
    annex_c: dict[str, Any] | None = None,
) -> str | None:
    annex = annex_c if annex_c is not None else (
        contract.get("annexVsMain") if isinstance(contract.get("annexVsMain"), dict) else {}
    )
    for raw in (annex.get("jointKind"), contract.get("jointKind")):
        kind = normalize_joint_kind(None if raw is None else str(raw))
        if kind:
            return kind
    return infer_joint_kind(str(annex.get("joint") or contract.get("joint") or ""))


def parse_factory_joint_kind(factory: Path | None) -> str | None:
    """Read ``jointKind`` from EXT or header JSON; does not guess 0.55."""
    if factory is None or not factory.exists():
        return None
    text = factory.read_text(encoding="utf-8", errors="ignore")
    m = re.search(r"const\s+EXT\s*=\s*\{([\s\S]*?)\n\};", text)
    if m:
        km = re.search(r"\bjointKind\s*:\s*['\"]([^'\"]+)['\"]", m.group(1))
        if km:
            kind = normalize_joint_kind(km.group(1))
            if kind:
                return kind
    return None


def parse_contract_from_spec(spec: Path | None) -> dict[str, Any]:
    if spec is None or not spec.exists():
        return {}
    try:
        data = json.loads(spec.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return {}
    cam = data.get("referenceCamera") or {}
    pc = cam.get("proportionContract") or data.get("proportionContract") or {}
    return pc if isinstance(pc, dict) else {}


def parse_contract_from_factory(factory: Path | None) -> dict[str, Any]:
    """Optional embedded JSON after ``proportionContract:`` in a block comment."""
    if factory is None or not factory.exists():
        return {}
    text = factory.read_text(encoding="utf-8", errors="ignore")
    m = re.search(
        r"proportionContract\s*:\s*(\{[\s\S]*?\})\s*(?:\n\s*\*|\n\s*//|\n\s*\*/)",
        text,
    )
    if not m:
        # try bare JSON object in header with frontHW key
        m2 = re.search(
            r"(\{\s*\"frontHW\"\s*:[\s\S]*?\})",
            text,
        )
        if not m2:
            return {}
        raw = m2.group(1)
    else:
        raw = m.group(1)
    # Strip JS comment stars inside
    raw = re.sub(r"\n\s*\*", "\n", raw)
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return {}


def measure_screen_proportions(path: Path, *, mode: str) -> dict[str, Any]:
    """Measure frontHW / endDH via roof-top kink crease (front vs end)."""
    im = Image.open(path).convert("RGB")
    rgb = np.asarray(im)
    h_img, w_img = rgb.shape[:2]
    mask = _fg_mask(rgb, mode=mode)
    x0, y0, x1, y1 = _bbox(mask)
    bw = max(1, x1 - x0)
    bh = max(1, y1 - y0)

    # Roof silhouette: min y per x
    tops: list[tuple[int, int]] = []
    step = 2 if bw > 80 else 1
    for x in range(x0, x1 + 1, step):
        col = np.where(mask[:, x])[0]
        if len(col):
            tops.append((x, int(col.min())))
    if len(tops) < 8:
        raise ValueError(f"insufficient roof samples in {path}")

    ymin = min(t[1] for t in tops)
    plateau = [t for t in tops if t[1] <= ymin + max(10, bh // 40)]
    if not plateau:
        plateau = tops[: max(3, len(tops) // 10)]
    x_peak = min(plateau, key=lambda t: t[1])[0]
    after = [t for t in tops if t[0] >= x_peak]
    crease = after[-1][0]
    drop = max(28, bh // 16)
    for i in range(1, len(after)):
        if after[i][1] >= ymin + drop:
            crease = after[i][0]
            break

    y_mid = y0 + int(0.34 * bh)
    row = np.where(mask[y_mid])[0]
    if len(row) < 6:
        raise ValueError(f"empty mid row in {path}")
    left = int(row[0])
    right = int(row[-1])

    # Clamp crease into span
    crease = int(max(left + 4, min(right - 4, crease)))
    front_w = max(1, crease - left)
    end_w = max(1, right - crease)

    # Clay boxes have a flat roof: silhouette crease hugs the right edge and
    # endW collapses. Fall back to the front/end luminance corner on the same row.
    span = max(1, right - left)
    if end_w < max(10, int(0.16 * span)):
        y_lum = min(h_img - 1, max(0, y_mid))
        lum = rgb[y_lum].mean(axis=1)
        left_face = float(np.mean(lum[left : left + max(6, span // 20)]))
        lum_crease = None
        run = 0
        thresh = 3.2 if mode == "render" else 12.0
        for x in range(left + 8, right - 8):
            if abs(float(lum[x]) - left_face) > thresh:
                run += 1
                if run >= 4:
                    lum_crease = x - 3
                    break
            else:
                run = 0
        if lum_crease is not None:
            crease = int(max(left + 4, min(right - 4, lum_crease)))
            front_w = max(1, crease - left)
            end_w = max(1, right - crease)

    fx = left + front_w // 2
    col = np.where(mask[:, fx])[0]
    if len(col) < 6:
        col = np.where(mask[:, (left + right) // 2])[0]
    height = int(col.max() - col.min()) if len(col) else bh

    front_hw = float(height) / float(front_w)
    end_dh = float(end_w) / float(height)

    right_cropped = x1 >= (w_img - 2)
    top_clipped = y0 <= 1

    # Annex height proxy: leftmost lobe in lower band vs main height
    annex_h_ratio = None
    y_lo = y0 + int(0.55 * bh)
    y_hi = y1
    left_main = left
    # rows where silhouette extends clearly left of main tower left at mid
    annex_ys: list[int] = []
    for y in range(y_lo, y_hi):
        xs = np.where(mask[y])[0]
        if len(xs) < 4:
            continue
        if int(xs[0]) < left_main - max(8, bw // 25):
            annex_ys.append(y)
    if len(annex_ys) >= 6:
        annex_h = max(annex_ys) - min(annex_ys)
        annex_h_ratio = round(float(annex_h) / float(max(height, 1)), 4)

    return {
        "path": str(path),
        "mode": mode,
        "bbox": [x0, y0, x1, y1],
        "creaseX": crease,
        "leftX": left,
        "rightX": right,
        "frontW": front_w,
        "endW": end_w,
        "height": height,
        "frontHW": round(front_hw, 4),
        "endDH": round(end_dh, 4),
        "faceAspectFE": round(float(front_w) / float(end_w), 4),
        "annexHRatioScreen": annex_h_ratio,
        "rightCropped": right_cropped,
        "topClipped": top_clipped,
    }


def _rel_err(a: float, b: float) -> float:
    denom = max(abs(b), 1e-6)
    return abs(a - b) / denom


def compare(
    ref: dict[str, Any],
    ren: dict[str, Any],
    *,
    ext: dict[str, float],
    contract: dict[str, Any],
    tol_front: float,
    tol_end: float,
    tol_annex: float,
) -> dict[str, Any]:
    reasons: list[str] = []
    soft: list[str] = []
    ok = True

    # --- 1) Screen frontHW ---
    fe = _rel_err(ren["frontHW"], ref["frontHW"])
    if fe > tol_front:
        ok = False
        reasons.append(
            f"frontHW mismatch: ref={ref['frontHW']:.3f} render={ren['frontHW']:.3f} "
            f"relErr={fe:.3f} > {tol_front:.2f} "
            f"(edit mainW/mainH only; do not thrash mainD)"
        )
    else:
        soft.append(f"frontHW ok ref={ref['frontHW']:.3f} rend={ren['frontHW']:.3f} err={fe:.3f}")

    # --- 2) Screen endDH ---
    crop_soft = bool(ref.get("rightCropped") or ren.get("rightCropped"))
    ee = _rel_err(ren["endDH"], ref["endDH"])
    if ee > tol_end:
        msg = (
            f"endDH mismatch: ref={ref['endDH']:.3f} render={ren['endDH']:.3f} "
            f"relErr={ee:.3f} > {tol_end:.2f} (edit mainD only)"
        )
        if crop_soft:
            soft.append(msg + " [soft: right-edge crop]")
        else:
            ok = False
            reasons.append(msg)
    else:
        soft.append(f"endDH ok ref={ref['endDH']:.3f} rend={ren['endDH']:.3f} err={ee:.3f}")

    if ren.get("topClipped"):
        soft.append(
            "render top-clipped (y≈0): orthoDistance too small — "
            "inflates perceived height; raise orthoDistance before W/D polish"
        )

    # --- 3) World plan aspect (slab vs near-square) ---
    main_w = ext.get("mainW")
    main_d = ext.get("mainD")
    main_h = ext.get("mainH")
    plan_kind = str(contract.get("planKind") or "").lower()
    contract_aspect = contract.get("planAspect")  # expected mainW/mainD
    world_wd = None
    if main_w and main_d and main_d > 0:
        world_wd = main_w / main_d
        expect_slab = plan_kind == "slab"
        if isinstance(contract_aspect, (int, float)) and contract_aspect > 0:
            if _rel_err(world_wd, float(contract_aspect)) > 0.22:
                ok = False
                reasons.append(
                    f"planAspect mismatch: factory mainW/mainD={world_wd:.3f} "
                    f"contract={float(contract_aspect):.3f}"
                )
            expect_slab = expect_slab or float(contract_aspect) >= MIN_SLAB_WD
        # Auto: reference front face much wider than end → thin slab expected,
        # unless the contract already named a non-slab plan (iso 3/4 always has FE>1).
        if ref.get("faceAspectFE", 0) >= AUTO_SLAB_SCREEN_FE and plan_kind not in (
            "bar", "tower", "square", "cube",
        ):
            expect_slab = True
        if expect_slab and world_wd < NEAR_SQUARE_WD:
            ok = False
            reasons.append(
                f"near-square plan while slab expected: mainW/mainD={world_wd:.3f} "
                f"< {NEAR_SQUARE_WD:.2f} (ref faceAspect front/end="
                f"{ref.get('faceAspectFE')}; increase mainW and/or decrease mainD — "
                f"do not raise both)"
            )

    # --- 4) annexVsMain from factory EXT ---
    annex_c = contract.get("annexVsMain") if isinstance(contract.get("annexVsMain"), dict) else {}
    pav_h, pav_w, pav_d = ext.get("pavH"), ext.get("pavW"), ext.get("pavD")
    factory_annex: dict[str, float] = {}
    if main_h and pav_h is not None:
        factory_annex["H"] = pav_h / main_h
    if main_w and pav_w is not None:
        factory_annex["W"] = pav_w / main_w
    if main_d and pav_d is not None:
        factory_annex["D"] = pav_d / main_d

    if pav_d is not None and main_d is not None and pav_d > main_d * 1.02:
        ok = False
        reasons.append(
            f"annexD > mainD: pavD={pav_d} mainD={main_d} "
            f"(cap annexD ≤ mainD unless contract explicitly allows)"
        )

    for key in ("H", "W", "D"):
        if key in annex_c and key in factory_annex:
            target = float(annex_c[key])
            got = factory_annex[key]
            if abs(got - target) > tol_annex:
                ok = False
                reasons.append(
                    f"annexVsMain.{key} mismatch: factory={got:.3f} contract={target:.3f} "
                    f"(abs>{tol_annex:.2f}); derive pav* from main* × ratio"
                )

    # Screen annex H vs factory / contract (advisory or hard if far)
    if ren.get("annexHRatioScreen") is not None and "H" in factory_annex:
        scr = float(ren["annexHRatioScreen"])
        fac = factory_annex["H"]
        if abs(scr - fac) > max(tol_annex * 2.5, 0.10):
            soft.append(
                f"annexH screen≈{scr:.3f} vs factory H={fac:.3f} "
                f"(check pavH or joint; screen mixes foreshortening)"
            )
        if annex_c.get("H") is not None and abs(scr - float(annex_c["H"])) > 0.12:
            # hard if both screen and contract disagree strongly with... actually
            # prefer factory vs contract as hard; screen as soft unless no contract
            if "H" not in annex_c:
                pass
            else:
                soft.append(
                    f"annexH screen≈{scr:.3f} vs contract H={float(annex_c['H']):.3f}"
                )

    # --- 5) Joint (kind-specific; never default to front-podium 0.55) ---
    proud = ext.get("pavFrontProud")
    joint_kind = resolve_joint_kind(contract, annex_c)
    if proud is not None and pav_d is not None and pav_d > 0:
        ratio = proud / pav_d
        if joint_kind == "front-podium":
            if ratio < FRONT_PROJ_MIN:
                ok = False
                reasons.append(
                    f"joint frontProj/pavD={ratio:.3f} < {FRONT_PROJ_MIN:.2f} "
                    f"(jointKind=front-podium; raise pavFrontProud or shorten pavD)"
                )
        elif joint_kind == "side-l":
            if ratio >= SIDE_L_PROUD_MAX:
                ok = False
                reasons.append(
                    f"joint frontProj/pavD={ratio:.3f} >= {SIDE_L_PROUD_MAX:.2f} "
                    f"(jointKind=side-l front-stack; annex hides main +Z — cut pavFrontProud)"
                )
        elif joint_kind == "side-pier":
            if ratio >= FRONT_PROJ_MIN:
                ok = False
                reasons.append(
                    f"joint frontProj/pavD={ratio:.3f} >= {FRONT_PROJ_MIN:.2f} "
                    f"(jointKind=side-pier but numbers are front-podium)"
                )
        elif joint_kind in ("t-plan", "none"):
            soft.append(f"jointKind={joint_kind}: skip frontProj numeric gate")
        else:
            soft.append(
                "jointKind missing — do not assume front-podium 0.55; "
                "write annexVsMain.jointKind "
                "(front-podium | side-l | side-pier | t-plan | none)"
            )
            if ratio >= FRONT_PROJ_MIN:
                soft.append(
                    f"frontProj/pavD={ratio:.3f} looks like front-podium; "
                    "confirm on sheet: is main front still visible beside annex?"
                )
            elif ratio < 0.25:
                soft.append(
                    f"frontProj/pavD={ratio:.3f} looks like side-l / flush; "
                    "confirm on sheet: does annex sit beside main or in front of it?"
                )
    elif (pav_d is not None or proud is not None) and not joint_kind:
        soft.append(
            "write annexVsMain.jointKind before applying a numeric joint gate"
        )

    # Contract presence
    if not contract:
        soft.append(
            "no proportionContract in spec/factory — screen ref↔render still enforced; "
            "write referenceCamera.proportionContract to lock annexVsMain"
        )
    elif not annex_c:
        soft.append("proportionContract missing annexVsMain — annex EXT ratios not locked")

    advice = (
        "Keep camera locked. Fix ONE axis family: frontHW→mainW/mainH; "
        "endDH→mainD; annex→derive from annexVsMain; "
        "joint→jointKind first then pavFrontProud. "
        "Do not thrash W+D together. Re-capture then re-run this gate."
        if not ok
        else "Proportion gate PASS. Re-check combined silhouette on cmp sheet before unlocking later passes."
    )

    return {
        "pass": ok,
        "reference": ref,
        "render": ren,
        "factoryExt": ext,
        "factoryAnnexVsMain": {k: round(v, 4) for k, v in factory_annex.items()},
        "worldPlanAspect": None if world_wd is None else round(world_wd, 4),
        "jointKind": joint_kind,
        "contract": contract,
        "reasons": reasons,
        "notes": soft,
        "advice": advice,
        "tolerances": {
            "frontHW": tol_front,
            "endDH": tol_end,
            "annexAbs": tol_annex,
            "frontProjMin": FRONT_PROJ_MIN,
            "sideLProudMax": SIDE_L_PROUD_MAX,
            "nearSquareWD": NEAR_SQUARE_WD,
        },
    }


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--reference", type=Path, required=True)
    p.add_argument("--render", type=Path, required=True)
    p.add_argument("--factory", type=Path, default=None)
    p.add_argument("--spec", type=Path, default=None,
                   help="object-sculpt-spec.json with referenceCamera.proportionContract")
    p.add_argument("--tol-front", type=float, default=TOL_FRONT_HW)
    p.add_argument("--tol-end", type=float, default=TOL_END_DH)
    p.add_argument("--tol-annex", type=float, default=TOL_ANNEX_ABS)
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
        guess = ren_path.parents[1] / "src" / "createThingModel.js"
        if guess.exists():
            factory = guess
    spec = args.spec
    if spec is None and factory is not None:
        guess_spec = factory.expanduser().resolve().parents[1] / "object-sculpt-spec.json"
        if guess_spec.exists():
            spec = guess_spec

    try:
        ref = measure_screen_proportions(ref_path, mode="ref")
        ren = measure_screen_proportions(ren_path, mode="render")
        factory_path = factory.expanduser().resolve() if factory else None
        ext = parse_factory_ext(factory_path)
        contract = parse_contract_from_spec(spec.expanduser().resolve() if spec else None)
        if not contract:
            contract = parse_contract_from_factory(factory_path)
        factory_kind = parse_factory_joint_kind(factory_path)
        if factory_kind:
            annex = contract.get("annexVsMain")
            if isinstance(annex, dict):
                annex.setdefault("jointKind", factory_kind)
            else:
                contract.setdefault("jointKind", factory_kind)
        result = compare(
            ref,
            ren,
            ext=ext,
            contract=contract,
            tol_front=args.tol_front,
            tol_end=args.tol_end,
            tol_annex=args.tol_annex,
        )
    except Exception as exc:
        print(f"FAIL proportion-contract: {exc}", file=sys.stderr)
        return 2

    if args.json:
        print(json.dumps(result, indent=2, ensure_ascii=False))
    else:
        status = "PASS" if result["pass"] else "FAIL"
        print(f"{status} proportion-contract")
        print(
            f"  ref:  frontHW={ref['frontHW']:.3f} endDH={ref['endDH']:.3f} "
            f"faceFE={ref['faceAspectFE']:.3f}"
            + (" cropR" if ref.get("rightCropped") else "")
        )
        print(
            f"  rend: frontHW={ren['frontHW']:.3f} endDH={ren['endDH']:.3f} "
            f"faceFE={ren['faceAspectFE']:.3f}"
            + (" topClip" if ren.get("topClipped") else "")
        )
        if result.get("worldPlanAspect") is not None:
            print(f"  factory plan mainW/mainD={result['worldPlanAspect']}")
        if result.get("jointKind"):
            print(f"  jointKind={result['jointKind']}")
        if result.get("factoryAnnexVsMain"):
            print(f"  factory annexVsMain={result['factoryAnnexVsMain']}")
        for r in result["reasons"]:
            print(f"  - FAIL: {r}")
        for n in result["notes"]:
            print(f"  - note: {n}")
        print(f"  advice: {result['advice']}")

    if result["pass"] or args.warn_only:
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Blockout likeness gate: clay capture vs photo reference (silhouette-only).

Photo-vs-clay will tank SSIM / tonal / blowout / full Divine-Eye fidelity.
This gate **ignores material signals** and only scores silhouette vs reference:
  - objectness (same building outline family of shapes)
  - aspectRatioDelta (overall H/W)
  - edgeOverlap (outline agreement, soft)
  - scaleDelta (reported + soft warn; often camera framing)

Writes JSON with ok=true/false + actionable fixHints for the agent.
Exit 0 when scoring finished; exit 2 on missing files / evaluate crash.
"""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from divine_eye import evaluate  # noqa: E402

# divine_eye / objectness 用纯 Python 扫全图像素；手机原图 4K 会轻易超过 90s CLI 超时。
# 剪影门禁只看轮廓，降到此边长足够，且避免「截图成功、评分超时」假失败死循环。
SCORE_MAX_EDGE = 960


def _downscale_for_score(src: Path, max_edge: int = SCORE_MAX_EDGE) -> tuple[Path, Path | None]:
    """Return (path_to_use, temp_to_delete_or_None).

    Always re-encodes via Pillow when available so JPEG-misnamed-as-.png
    still scores. Large refs → temp PNG ≤ max_edge.
    """
    try:
        from PIL import Image
    except ImportError:
        return src, None
    try:
        with Image.open(src) as im:
            w, h = im.size
            long_edge = max(w, h)
            rgb = im.convert("RGB") if im.mode not in ("RGB", "L") else im
            # Misnamed JPEG / WEBP: always write a real PNG temp for stdlib readers.
            head = src.read_bytes()[:8]
            is_real_png = head == b"\x89PNG\r\n\x1a\n"
            if is_real_png and long_edge <= max_edge:
                return src, None
            if long_edge > max_edge:
                scale = max_edge / float(long_edge)
                nw = max(1, int(round(w * scale)))
                nh = max(1, int(round(h * scale)))
                _r = getattr(
                    getattr(Image, "Resampling", None),
                    "BILINEAR",
                    getattr(Image, "BILINEAR", 2),
                )
                out = rgb.resize((nw, nh), _r)
            else:
                out = rgb
            tmp = Path(tempfile.mkstemp(prefix="blk_score_", suffix=".png")[1])
            out.save(tmp, format="PNG", optimize=True)
            return tmp, tmp
    except Exception:
        return src, None

# Silhouette-only thresholds (no fidelity / ssim / tonal).
# Blockout = coarse mass OK: hard-fail only when clearly wrong family / needle /
# empty frame. Soft deltas → notes, not blockers.
OBJ_OK = 0.38
OBJ_HARD = 0.30
ASPECT_OK = 0.55
ASPECT_HARD = 0.72
EDGE_SOFT_MIN = 0.12
EDGE_HARD_MIN = 0.08
IOU_HARD = 0.08
IOU_EXTREME = 0.04
# If aspect is already soft-bad, require a bit more edge agreement.
EDGE_WHEN_ASPECT_SOFT = 0.16
SCALE_WARN = 0.55
# Framing noise common on oblique refs — only fail when grossly off.
SCALE_HARD = 0.72
# Divine-Eye silhouette reject + very low IoU → hard fail.
DIVINE_REJECT_IOU_MAX = 0.28
# When objectness + aspect + scale already pass, camera/perspective noise often
# tanks edgeOverlap / IoU. Relax those two unless edge/IoU is extreme.
GATE_MODE = "silhouette-only-v3.2-loose"


def _case_is_multiview(reference: Path | None) -> bool:
    """True when references.json lists ≥2 distinct front/rear/left/right views."""
    if reference is None:
        return False
    man = reference.parent / "references.json"
    if not man.is_file():
        return False
    try:
        data = json.loads(man.read_text(encoding="utf-8"))
    except Exception:
        return False
    elevs: set[str] = set()
    for view in data.get("views") or []:
        vp = str(view.get("viewpoint") or view.get("role") or "").lower()
        for key in ("front", "rear", "left", "right"):
            if key in vp:
                elevs.add(key)
    refs_dir = reference.parent / "references"
    if refs_dir.is_dir():
        for f in refs_dir.iterdir():
            if not f.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}:
                continue
            stem = f.stem.lower()
            for key in ("front", "rear", "left", "right"):
                if key in stem:
                    elevs.add(key)
    return len(elevs) >= 2


def _fixHints(
    *,
    obj: float | None,
    aspect: float,
    scale: float,
    edge: float,
    iou: float,
    multi_view: bool = False,
) -> list[str]:
    if multi_view:
        hints: list[str] = [
            "打开 renders/cmp-blockout.png：左参考右白模，只改几何剪影。",
            "对齐视口只锁剪影评分；多视角时须同时按 left/right 定进深、front/rear 定宽，禁止只摹第一张做成薄板。",
            "主体个数、相对位置、高宽比 + 侧立面进深。不要沿用任何预设体块配方。",
        ]
    else:
        hints = [
            "打开 renders/cmp-blockout.png：左参考右白模，只改几何剪影。",
            "单图体块：只锁左图——主体个数、相对位置、高宽比；俯视转角参考须同视角且 D 够厚（禁卡片侧影）。禁止空想侧翼。",
            "不要沿用任何预设体块配方；一次至少改 2 个关键尺寸。",
        ]
    # IoU collapse = camera/depth family broken; don't nudge H/W-only tweaks first.
    if 0 < iou < IOU_HARD:
        hints.insert(
            1 if multi_view else 1,
            "剪影重叠崩了（IoU 极低）：先看 cmp 是否细针/侧影——加厚主体 D + 相机对齐参考俯视转角，整段重写；禁止只拧 H/W 或加无关 podium。",
        )
    if aspect > ASPECT_HARD:
        hints.append(
            "高宽比严重偏离：按左图重写主楼高度与总宽；丢掉当前配方再写。"
            + ("（若 IoU 已极低，须与相机/进深同一轮改，勿单独拧高宽。）" if 0 < iou < IOU_HARD else "")
        )
    elif aspect > ASPECT_OK:
        hints.append(
            "高宽比偏离：抬主楼 H 或缩总宽；一次至少改 2 个关键尺寸。"
        )
    if obj is not None and obj < OBJ_OK:
        hints.append(
            "整体剪影不像参考：按左图重分体。禁止在旧盒子上微调交差。"
        )
    if iou >= IOU_HARD and iou < 0.18:
        hints.append(
            "剪影重叠过低：主体数量/位置不对。双塔或 L 形须分开两盒子（高矮可不同），不要用一块连续台阶体冒充。"
        )
    if edge < EDGE_SOFT_MIN or iou < 0.22:
        hints.append(
            "外轮廓不贴：对照左图改各主体的位置、进深与长轴方向（多主体通常同向平行）；"
            "按参考决定前后/左右关系，禁止默认「矮楼沿 Z 往里挪」；不要只纠左右同高。"
        )
    if scale > SCALE_WARN:
        hints.append(
            "画面占幅差大（scaleDelta 高）：调 REF_CAM.orthoDistance/eyeDist 或整体放大主体，使建筑在画幅中占比接近参考。"
        )
    hints.append(
        "禁止只改 0.1 级小数空转；改完必须重新 capture blockout 再评分。"
    )
    return hints


def decide(
    result: dict[str, Any],
    *,
    multi_view: bool = False,
) -> dict[str, Any]:
    signals = result.get("signals") or {}
    obj_raw = signals.get("objectness")
    obj = None if obj_raw is None else float(obj_raw)
    aspect = float(signals.get("aspectRatioDelta") or 0.0)
    scale = float(signals.get("scaleDelta") or 0.0)
    edge = float(signals.get("edgeOverlap") or 0.0)
    iou = float(signals.get("silhouetteIoU") or 0.0)
    fidelity = float(result.get("fidelity") or 0.0)  # report-only
    reasons: list[str] = []
    notes: list[str] = []

    if obj is not None and obj < OBJ_HARD:
        reasons.append(f"objectness {obj:.3f} < {OBJ_HARD}（剪影不像同一栋建筑）")
    elif obj is not None and obj < OBJ_OK:
        reasons.append(f"objectness {obj:.3f} < {OBJ_OK}（体块家族不够像参考）")

    if aspect > ASPECT_HARD:
        reasons.append(f"aspectRatioDelta {aspect:.3f} > {ASPECT_HARD}（高宽比严重偏离）")
    elif aspect > ASPECT_OK:
        notes.append(
            f"aspectRatioDelta {aspect:.3f} > {ASPECT_OK}（高宽比略偏；体块档记笔记不挡关）"
        )

    if scale > SCALE_HARD:
        reasons.append(
            f"scaleDelta {scale:.3f} > {SCALE_HARD}（画面占幅/体量尺度差过大；对照 cmp 改主体尺度或相机）"
        )
    elif scale > SCALE_WARN:
        notes.append(
            f"scaleDelta {scale:.3f} > {SCALE_WARN}（占幅略偏；体块档记笔记不挡关）"
        )

    # Core family = recognizable mass + not grossly wrong proportions/framing.
    core_family_ok = (
        (obj is None or obj >= OBJ_OK)
        and aspect <= ASPECT_HARD
        and scale <= SCALE_HARD
        and not reasons
    )

    # Edge: hard only when extreme; soft edge never blocks when mass family OK.
    aspect_soft = aspect > (ASPECT_OK * 0.85)
    obj_soft = obj is not None and obj < (OBJ_OK + 0.05)
    if edge < EDGE_HARD_MIN and edge > 0:
        reasons.append(
            f"edgeOverlap {edge:.3f} < {EDGE_HARD_MIN}（外轮廓严重不贴）"
        )
    elif (
        not core_family_ok
        and obj_soft
        and (aspect_soft or obj_soft)
        and edge < EDGE_WHEN_ASPECT_SOFT
    ):
        reasons.append(
            f"edgeOverlap {edge:.3f} < {EDGE_WHEN_ASPECT_SOFT}（体块家族弱且外轮廓不够贴）"
        )
    elif core_family_ok and 0 < edge < EDGE_SOFT_MIN:
        notes.append(
            f"edgeOverlap {edge:.3f} 偏低但体块家族已过：按拍摄角度噪声放行（仍须 ≥{EDGE_HARD_MIN}）"
        )

    # IoU: hard only when extremely low, or mass family also weak.
    other_sil_ok = (
        (obj is None or obj >= OBJ_OK)
        and aspect <= ASPECT_HARD
        and scale <= SCALE_HARD
    )
    if 0 < iou < IOU_EXTREME:
        reasons.append(
            f"silhouetteIoU {iou:.3f} < {IOU_EXTREME}（剪影重叠极低；对照参考重分体后再 capture blockout）"
        )
    elif 0 < iou < IOU_HARD and not other_sil_ok:
        reasons.append(
            f"silhouetteIoU {iou:.3f} < {IOU_HARD}（剪影重叠过低；对照参考重分体后再 capture blockout）"
        )
    elif 0 < iou < IOU_HARD and other_sil_ok:
        notes.append(
            f"silhouetteIoU {iou:.3f} 偏低但 objectness/高宽比/scale 已过：体块档放行"
        )

    if obj is None:
        if aspect > ASPECT_HARD:
            reasons.append(f"无 objectness 且 aspectRatioDelta {aspect:.3f} > {ASPECT_HARD}")
        if edge < EDGE_HARD_MIN and not core_family_ok:
            reasons.append(f"无 objectness 且 edgeOverlap {edge:.3f} < {EDGE_HARD_MIN}")

    verdict = str(result.get("verdict") or "").lower()
    if verdict == "reject" and 0 < iou < DIVINE_REJECT_IOU_MAX:
        # Coarse blockout: if mass family OK and IoU not extreme, don't block on Divine.
        if other_sil_ok and iou >= IOU_EXTREME:
            notes.append(
                f"divineVerdict=reject 且 IoU {iou:.3f}：体块家族已过，按粗体块放行（IoU≥{IOU_EXTREME}）"
            )
        elif core_family_ok and iou >= IOU_HARD:
            notes.append(
                f"divineVerdict=reject 且 IoU {iou:.3f}：核心指标已过，按参考拍摄角度放行（IoU≥{IOU_HARD}）"
            )
        else:
            reasons.append(
                f"divineVerdict=reject 且 silhouetteIoU {iou:.3f} < {DIVINE_REJECT_IOU_MAX}（剪影家族亦被 Divine 否决；按 cmp 重分体）"
            )

    # Silhouette composite (informational; not a separate hard gate).
    obj_term = 0.5 if obj is None else max(0.0, min(1.0, (obj - 0.25) / 0.35))
    aspect_term = max(0.0, 1.0 - aspect / ASPECT_HARD)
    edge_term = max(0.0, min(1.0, edge / 0.35))
    silhouette_score = round(0.45 * obj_term + 0.35 * aspect_term + 0.20 * edge_term, 4)

    ok = len(reasons) == 0
    hints = (
        []
        if ok
        else _fixHints(
            obj=obj,
            aspect=aspect,
            scale=scale,
            edge=edge,
            iou=iou,
            multi_view=multi_view,
        )
    )

    return {
        "ok": ok,
        "passId": "blockout",
        "scoredAt": datetime.now(timezone.utc).isoformat(),
        "gateMode": GATE_MODE,
        "evidenceMode": "multi-view" if multi_view else "single-view",
        "coreFamilyOk": core_family_ok,
        "silhouetteScore": silhouette_score,
        "fidelity": round(fidelity, 4),  # report-only (photo-vs-clay; not gated)
        "objectness": None if obj is None else round(obj, 4),
        "aspectRatioDelta": round(aspect, 4),
        "scaleDelta": round(scale, 4),
        "edgeOverlap": round(edge, 4),
        "silhouetteIoU": round(iou, 4),
        "divineVerdict": result.get("verdict"),
        "divineAction": result.get("action"),
        "reasons": reasons,
        "notes": notes,
        "fixHints": hints,
        "thresholds": {
            "objectnessOk": OBJ_OK,
            "objectnessHard": OBJ_HARD,
            "aspectOk": ASPECT_OK,
            "aspectHard": ASPECT_HARD,
            "edgeSoftMin": EDGE_SOFT_MIN,
            "edgeHardMin": EDGE_HARD_MIN,
            "iouHard": IOU_HARD,
            "iouExtreme": IOU_EXTREME,
            "scaleHard": SCALE_HARD,
            "divineRejectIouMax": DIVINE_REJECT_IOU_MAX,
            "gateIgnoresFidelity": True,
            "coreFamilyRelaxesEdgeDivine": True,
        },
        "hint": (
            "体块剪影对照已过：可写 reviews/editor-handoff.json（skipToPass:structural-pass）。"
            if ok
            else "体块剪影未过：禁止 handoff。按 fixHints 对照 cmp-blockout.png 改 H/W/凹进后重新 capture。"
        ),
    }


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference", required=True, type=Path)
    parser.add_argument("--render", required=True, type=Path)
    parser.add_argument(
        "--out",
        type=Path,
        help="Write JSON report (e.g. reviews/blockout-likeness.json)",
    )
    args = parser.parse_args(argv)

    ref = args.reference.expanduser().resolve()
    ren = args.render.expanduser().resolve()
    if not ref.is_file():
        print(f"error: missing reference {ref}", file=sys.stderr)
        return 2
    if not ren.is_file():
        print(f"error: missing render {ren}", file=sys.stderr)
        return 2

    score_ref, tmp_ref = _downscale_for_score(ref)
    score_ren, tmp_ren = _downscale_for_score(ren)
    try:
        try:
            raw = evaluate(score_ref, score_ren)
        except Exception as exc:  # noqa: BLE001
            print(f"error: evaluate failed: {exc}", file=sys.stderr)
            return 2

        multi_view = _case_is_multiview(ref)
        decision = decide(raw, multi_view=multi_view)
        decision["reference"] = str(ref)
        decision["render"] = str(ren)
        if score_ref != ref or score_ren != ren:
            decision["scoreInputs"] = {
                "reference": str(score_ref),
                "render": str(score_ren),
                "maxEdge": SCORE_MAX_EDGE,
            }
        decision["signals"] = raw.get("signals")

        text = json.dumps(decision, indent=2, ensure_ascii=False)
        if args.out:
            out = args.out.expanduser().resolve()
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(text + "\n", encoding="utf-8")
        print(text)
        return 0
    finally:
        for p in (tmp_ref, tmp_ren):
            if p is not None:
                try:
                    p.unlink(missing_ok=True)
                except OSError:
                    pass


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

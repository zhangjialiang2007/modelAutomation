#!/usr/bin/env python3
"""Initialize a workspace case from templates/preview for img2thingjs."""

from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
TEMPLATE = ROOT / "templates" / "preview"

VIEWPOINT_HINTS = (
    ("rear", ("rear", "back", "hou", "bei")),
    ("left", ("left", "zuo")),
    ("right", ("right", "you")),
    ("side", ("side", "end", "elevation-side", "ce")),
    ("front", ("front", "elevation-front", "zheng")),
    ("iso", ("iso", "axon", "oblique", "three-quarter", "34", "3-4")),
    ("detail", ("detail", "close", "crop", "zoom")),
    ("plan", ("plan", "top", "bird")),
)


def guess_viewpoint(path: Path, explicit: str | None = None) -> str:
    if explicit:
        return explicit.strip().lower()
    stem = path.stem.lower()
    tokens = set(re.split(r"[^a-z0-9]+", stem)) - {""}
    # Also allow whole-stem exact / prefix-style tags without substring traps
    # (e.g. "end" must not match inside "reference").
    for label, keys in VIEWPOINT_HINTS:
        for k in keys:
            if k in tokens or stem == k or stem.startswith(f"{k}-") or stem.endswith(f"-{k}"):
                return label
    return "secondary"


def slug_id(path: Path, used: set[str]) -> str:
    base = re.sub(r"[^a-zA-Z0-9]+", "-", path.stem).strip("-").lower() or "ref"
    candidate = base
    n = 2
    while candidate in used:
        candidate = f"{base}-{n}"
        n += 1
    used.add(candidate)
    return candidate


# Phone / camera refs are often 4K+; pure-Python gates (divine_eye) choke on full res.
# 1920 long edge keeps silhouette + vision usable while staying well under score timeouts.
REFERENCE_MAX_EDGE = 1920


def copy_as_png(src: Path, dst: Path, *, max_edge: int = REFERENCE_MAX_EDGE) -> dict:
    """Copy/convert to PNG and downscale if long edge exceeds max_edge.

    Returns a small dict describing what happened (for CLI logs).
    Never writes a non-PNG payload under a .png name (JPEG-as-.png breaks
    forge/stage4_review stdlib PNG readers on Windows).
    """
    dst.parent.mkdir(parents=True, exist_ok=True)
    info: dict = {"src": str(src), "dst": str(dst), "compressed": False}
    try:
        from PIL import Image  # type: ignore

        # Pillow <9.1 has no Image.Resampling (Debian distro PIL is often old).
        _resample = getattr(
            getattr(Image, "Resampling", None),
            "LANCZOS",
            getattr(Image, "LANCZOS", 1),
        )

        with Image.open(src) as img:
            w, h = img.size
            info["srcSize"] = [w, h]
            mode = img.mode
            if mode not in ("RGB", "RGBA"):
                img = img.convert("RGBA" if "A" in img.getbands() else "RGB")
            long_edge = max(w, h)
            if long_edge > max_edge:
                scale = max_edge / float(long_edge)
                nw = max(1, int(round(w * scale)))
                nh = max(1, int(round(h * scale)))
                img = img.resize((nw, nh), _resample)
                info["compressed"] = True
                info["dstSize"] = [nw, nh]
            else:
                info["dstSize"] = [w, h]
            # Flatten huge RGBA phone shots to RGB PNG (smaller on disk; alpha unused for refs).
            if img.mode == "RGBA":
                bg = Image.new("RGB", img.size, (255, 255, 255))
                bg.paste(img, mask=img.split()[3])
                img = bg
            elif img.mode != "RGB":
                img = img.convert("RGB")
            img.save(dst, format="PNG", optimize=True)
            info["bytes"] = dst.stat().st_size if dst.is_file() else None
            return info
    except Exception as exc:  # noqa: BLE001
        info["pillowError"] = str(exc)
        # Only allow byte-copy when source is already a real PNG.
        try:
            head = src.read_bytes()[:8]
        except OSError:
            head = b""
        if head == b"\x89PNG\r\n\x1a\n":
            shutil.copy2(src, dst)
            info["copiedRawPng"] = True
            return info
        raise RuntimeError(
            f"无法将参考图转为真正的 PNG（需要 Pillow）。src={src} err={exc}"
        ) from exc


def write_manifest(dest: Path, views: list[dict], primary_id: str) -> Path:
    refs_dir = dest / "references"
    refs_dir.mkdir(parents=True, exist_ok=True)
    payload = {
        "schema": "img2thingjs.references.v1",
        "primaryId": primary_id,
        "views": views,
        "notes": (
            "primary = locked-camera / capture viewport / proportion gates / underlay default target. "
            "secondary views inform unseen elevations, end depth, and form cues not visible on primary."
        ),
    }
    out = refs_dir / "manifest.json"
    out.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    # Convenience copy at case root for preview fetch
    (dest / "references.json").write_text(
        json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    return out


def parse_extra_ref(raw: str) -> tuple[Path, str | None]:
    """Accept path or path@viewpoint / path|viewpoint.

    Do not treat Windows drive letters (C:\\...) as viewpoint separators.
    """
    raw = raw.strip()
    for sep in ("@", "|"):
        if sep in raw:
            left, right = raw.split(sep, 1)
            return Path(left.strip()), right.strip() or None
    # Optional path:viewpoint — but not "C:\\..." / "C:/..."
    if ":" in raw and not re.match(r"^[A-Za-z]:[\\/]", raw):
        left, right = raw.split(":", 1)
        return Path(left.strip()), right.strip() or None
    return Path(raw), None


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("name", help="workspace case folder name")
    p.add_argument("--force", action="store_true")
    p.add_argument(
        "--reference",
        help="primary reference image → workspace/reference.png (locked-camera authority)",
    )
    p.add_argument(
        "--extra-reference",
        action="append",
        default=[],
        metavar="PATH[@viewpoint]",
        help=(
            "additional reference view (repeatable). Optional @viewpoint tag, e.g. "
            "side.png@side or rear.jpg@rear. Stored under references/"
        ),
    )
    p.add_argument(
        "--primary-viewpoint",
        default=None,
        help="viewpoint tag for the primary reference (default: guess from filename or 'iso')",
    )
    p.add_argument(
        "--massing-glb",
        help="path to white-massing GLB to copy as massing.glb (proportion reference)",
    )
    p.add_argument(
        "--update-reference",
        help="update reference.png in an existing workspace (does not recreate workspace)",
    )
    p.add_argument(
        "--update-massing-glb",
        help="update massing.glb in an existing workspace (does not recreate workspace)",
    )
    p.add_argument(
        "--user",
        default="admin",
        help="workspace owner folder under workspace/<user>/<name> (admin|test|opc|opc-u-<hash>)",
    )
    p.add_argument(
        "--kind",
        choices=["building", "campus", "equipment", "cad"],
        default="building",
        help="project kind: building (default), campus, equipment, or cad (DXF/DWG → Blender)",
    )
    p.add_argument(
        "--backend",
        choices=["thingjs", "blender"],
        default="thingjs",
        help="modeling backend: thingjs (default) or blender (CLI headless GLB)",
    )
    args = p.parse_args(argv)
    # CAD / equipment always use Blender.
    if args.kind in ("cad", "equipment"):
        args.backend = "blender"

    dest = ROOT / "workspace" / args.user / args.name
    (ROOT / "workspace" / args.user).mkdir(parents=True, exist_ok=True)

    if args.update_reference:
        ref_src = Path(args.update_reference).resolve()
        if not ref_src.exists():
            print(f"ERROR: reference image not found: {ref_src}", file=sys.stderr)
            return 1
        ref_dst = dest / "reference.png"
        if not dest.exists():
            print(f"ERROR: workspace does not exist: {dest}", file=sys.stderr)
            return 1
        copy_info = copy_as_png(ref_src, ref_dst)
        if copy_info.get("compressed"):
            print(
                f"reference updated (compressed {copy_info.get('srcSize')} → {copy_info.get('dstSize')}): "
                f"{ref_src} -> {ref_dst}"
            )
        else:
            print(f"reference updated: {ref_src} -> {ref_dst}")
        return 0

    if args.update_massing_glb:
        glb_src = Path(args.update_massing_glb).resolve()
        if not glb_src.exists():
            print(f"ERROR: massing GLB not found: {glb_src}", file=sys.stderr)
            return 1
        if not dest.exists():
            print(f"ERROR: workspace does not exist: {dest}", file=sys.stderr)
            return 1
        glb_dst = dest / "massing.glb"
        shutil.copy2(glb_src, glb_dst)
        print(f"massing.glb updated: {glb_src} -> {glb_dst}")
        return 0

    if dest.exists() and not args.force:
        print(f"exists: {dest} (use --force)", file=sys.stderr)
        return 2

    dest.mkdir(parents=True, exist_ok=True)
    (dest / "src").mkdir(exist_ok=True)
    (dest / "renders").mkdir(exist_ok=True)
    (dest / "intake").mkdir(exist_ok=True)

    shutil.copy2(TEMPLATE / "preview.html", dest / "preview.html")
    shutil.copy2(TEMPLATE / "thingjs-runtime.mjs", dest / "thingjs-runtime.mjs")
    status_src = TEMPLATE / "pipeline-status.json"
    if status_src.exists():
        shutil.copy2(status_src, dest / "pipeline-status.json")
    task_src = TEMPLATE / "task-status.json"
    if task_src.exists():
        shutil.copy2(task_src, dest / "task-status.json")
    for name in (
        "createThingModel.js",
        "exportGlb.js",
        "stageWatch.js",
        "massingEditor.js",
        "massingGhost.js",
        "axisGizmo.js",
        "antennaTemplate.js",
        "rooftopAntennas.js",
        "campusPick.js",
    ):
        src = TEMPLATE / "src" / name
        if src.exists():
            shutil.copy2(src, dest / "src" / name)

    # Campus mode: overwrite factory with courtyard stub + seed units metadata
    reviews = dest / "reviews"
    reviews.mkdir(exist_ok=True)
    now_iso = __import__("datetime").datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ")
    if args.kind == "campus":
        campus_factory = TEMPLATE / "src" / "createThingModel.campus.js"
        if campus_factory.exists():
            shutil.copy2(campus_factory, dest / "src" / "createThingModel.js")
            print("campus factory installed")
        kind_doc = {
            "schema": "img2thingjs.project-kind.v1",
            "kind": "campus",
            "updatedAt": now_iso,
        }
        (reviews / "project-kind.json").write_text(
            json.dumps(kind_doc, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        units = [
            {"id": "bldg-A1", "label": "A1", "massName": "bldg-A1", "status": "massing"},
            {"id": "bldg-A2", "label": "A2", "massName": "bldg-A2", "status": "massing"},
            {"id": "bldg-A3", "label": "A3", "massName": "bldg-A3", "status": "massing"},
            {"id": "bldg-B1", "label": "B1", "massName": "bldg-B1", "status": "massing"},
            {"id": "bldg-B2", "label": "B2", "massName": "bldg-B2", "status": "massing"},
            {"id": "bldg-B3", "label": "B3", "massName": "bldg-B3", "status": "massing"},
            {"id": "bldg-C1", "label": "C1", "massName": "bldg-C1", "status": "massing"},
            {"id": "link-AB", "label": "连廊 AB", "massName": "link-AB", "status": "massing"},
        ]
        for u in units:
            (dest / "units" / u["id"] / "references").mkdir(parents=True, exist_ok=True)
        units_doc = {
            "schema": "img2thingjs.campus-units.v1",
            "sitePad": "mass-campus-ground",
            "units": units,
            "updatedAt": kind_doc["updatedAt"],
        }
        (reviews / "campus-units.json").write_text(
            json.dumps(units_doc, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        print("campus units seeded")
    elif args.kind == "equipment":
        kind_doc = {
            "schema": "img2thingjs.project-kind.v1",
            "kind": "equipment",
            "updatedAt": now_iso,
        }
        (reviews / "project-kind.json").write_text(
            json.dumps(kind_doc, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        equipment_mode = {
            "schema": "img2equipment.mode.v1",
            "enabled": True,
            "family": "generic",
            "familyLabel": "通用设备（外观·证据优先）",
            "exteriorOnly": True,
            "excludeSurroundings": True,
            "stages": [
                {"id": "primary-parts", "pass": "blockout", "label": "主体零件"},
                {"id": "mid-parts", "pass": "structural-pass", "label": "中部零件"},
                {"id": "detail-parts", "pass": "form-refinement", "label": "细部零件"},
                {"id": "material-pass", "pass": "material-pass", "label": "材质"},
            ],
            "updatedAt": now_iso,
        }
        (reviews / "equipment-mode.json").write_text(
            json.dumps(equipment_mode, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        equipment_parts = {
            "schema": "img2equipment.parts.v1",
            "case": args.name,
            "family": "generic",
            "authority": "pending-derive",
            "exteriorOnly": True,
            "excludeSurroundings": True,
            "primaryList": [],
            "midList": [],
            "detailList": [],
            "excludedSurroundings": [
                "pipe-rack uprights",
                "scaffold poles",
                "plant steel beams",
                "distant piping",
            ],
            "excludedInternals": ["impeller", "cutaway", "internal shaft"],
            "updatedAt": now_iso,
        }
        (reviews / "equipment-parts.json").write_text(
            json.dumps(equipment_parts, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        print("equipment mode seeded")
    elif args.kind == "cad":
        kind_doc = {
            "schema": "img2thingjs.project-kind.v1",
            "kind": "cad",
            "updatedAt": now_iso,
        }
        (reviews / "project-kind.json").write_text(
            json.dumps(kind_doc, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        (dest / "cad").mkdir(parents=True, exist_ok=True)
        print("cad mode seeded")
    else:
        kind_doc = {
            "schema": "img2thingjs.project-kind.v1",
            "kind": "building",
            "updatedAt": now_iso,
        }
        (reviews / "project-kind.json").write_text(
            json.dumps(kind_doc, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )

    # Modeling backend (thingjs default | blender CLI)
    backend = getattr(args, "backend", "thingjs") or "thingjs"
    reviews = dest / "reviews"
    reviews.mkdir(exist_ok=True)
    backend_doc = {
        "schema": "img2thingjs.modeling-backend.v1",
        "backend": backend,
        "updatedAt": __import__("datetime").datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    (reviews / "modeling-backend.json").write_text(
        json.dumps(backend_doc, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    if backend == "blender":
        blender_tmpl = ROOT / "templates" / "blender"
        (dest / "scripts").mkdir(parents=True, exist_ok=True)
        (dest / "exports").mkdir(parents=True, exist_ok=True)
        for fname in ("build_scene.py", "geom_ops.py"):
            src = blender_tmpl / fname
            if src.exists():
                shutil.copy2(src, dest / "scripts" / fname)
        preview_glb = blender_tmpl / "preview-glb.html"
        if preview_glb.exists():
            shutil.copy2(preview_glb, dest / "preview-glb.html")
        print(
            "blender backend scaffold installed "
            "(img2blender: empty build_scene + geom_ops; no default massing)"
        )

    vendor_src = TEMPLATE / "vendor" / "thing.auth.umd.min.js"
    vendor_dst = dest / "vendor"
    vendor_dst.mkdir(exist_ok=True)
    if vendor_src.exists():
        shutil.copy2(vendor_src, vendor_dst / "thing.auth.umd.min.js")
    capture_src = TEMPLATE / "intake" / "capture_preview.py"
    if capture_src.exists():
        shutil.copy2(capture_src, dest / "intake" / "capture_preview.py")

    reviews = dest / "reviews"
    reviews.mkdir(exist_ok=True)
    lock_path = reviews / "camera-lock.json"
    if not lock_path.exists() or args.force:
        lock_path.write_text(
            json.dumps(
                {
                    "schema": "img2thingjs.camera-lock.v1",
                    "unlocked": False,
                    "reason": "init_workspace default — tune REF_CAM before EXT",
                    "updatedAt": None,
                },
                indent=2,
                ensure_ascii=False,
            )
            + "\n",
            encoding="utf-8",
        )

    views: list[dict] = []
    used_ids: set[str] = set()
    primary_id = "primary"

    ref_dst = dest / "reference.png"
    if args.reference:
        ref_src = Path(args.reference).resolve()
        if not ref_src.exists():
            print(f"ERROR: reference image not found: {ref_src}", file=sys.stderr)
            return 1
        copy_info = copy_as_png(ref_src, ref_dst)
        if copy_info.get("compressed"):
            print(
                f"reference (primary, compressed {copy_info.get('srcSize')} → {copy_info.get('dstSize')}): "
                f"{ref_src} -> {ref_dst}"
            )
        else:
            print(f"reference (primary): {ref_src} -> {ref_dst}")
        vp = guess_viewpoint(ref_src, args.primary_viewpoint) if args.primary_viewpoint else (
            guess_viewpoint(ref_src) if guess_viewpoint(ref_src) != "secondary" else "iso"
        )
        used_ids.add(primary_id)
        views.append(
            {
                "id": primary_id,
                "path": "reference.png",
                "file": "reference.png",
                "role": "primary",
                "viewpoint": vp,
                "source": str(ref_src).replace("\\", "/"),
            }
        )
    elif ref_dst.exists():
        print(f"WARNING: keeping existing reference.png at {ref_dst}")
        used_ids.add(primary_id)
        views.append(
            {
                "id": primary_id,
                "path": "reference.png",
                "file": "reference.png",
                "role": "primary",
                "viewpoint": args.primary_viewpoint or "iso",
            }
        )
    else:
        print(
            "NOTE: no reference.png — pass --reference <path> or copy one manually "
            "into the workspace before previewing.",
            file=sys.stderr,
        )

    refs_dir = dest / "references"
    for raw in args.extra_reference:
        extra_path, explicit_vp = parse_extra_ref(raw)
        extra_src = extra_path.expanduser().resolve()
        if not extra_src.is_file():
            print(f"ERROR: extra reference not found: {extra_src}", file=sys.stderr)
            return 1
        vid = slug_id(extra_src, used_ids)
        rel = f"references/{vid}.png"
        copy_as_png(extra_src, dest / rel)
        vp = guess_viewpoint(extra_src, explicit_vp)
        views.append(
            {
                "id": vid,
                "path": rel.replace("\\", "/"),
                "file": rel.replace("\\", "/"),
                "role": "secondary",
                "viewpoint": vp,
                "source": str(extra_src).replace("\\", "/"),
            }
        )
        print(f"extra-reference: {extra_src} -> {dest / rel} (viewpoint={vp})")

    if views:
        man = write_manifest(dest, views, primary_id if primary_id in used_ids else views[0]["id"])
        print(f"references manifest: {man} ({len(views)} view(s))")

    glb_dst = dest / "massing.glb"
    if args.massing_glb:
        glb_src = Path(args.massing_glb).resolve()
        if not glb_src.exists():
            print(f"ERROR: massing GLB not found: {glb_src}", file=sys.stderr)
            return 1
        shutil.copy2(glb_src, glb_dst)
        print(f"massing.glb: {glb_src} -> {glb_dst}")
    elif glb_dst.exists():
        print(f"WARNING: keeping existing massing.glb at {glb_dst}")
    else:
        print(
            "WARNING: no massing.glb — skill default requires a white-massing GLB. "
            "Pass --massing-glb <path> or copy massing.glb into the workspace.",
            file=sys.stderr,
        )

    print(dest)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

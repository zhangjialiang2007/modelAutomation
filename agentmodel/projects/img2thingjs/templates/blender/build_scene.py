"""
img2blender · empty starter scene (NOT ThingJS, NOT default massing).

Init state = camera + sun only. Agent must rewrite from multi-view evidence:
  references.json views are equal — front/rear set width, left/right set depth.
  reference.png = captureView only (camera lock / likeness left image), not sole truth.
  blockout → structural-pass → form-refinement → material-pass
using scripts/geom_ops.py (Boolean / Bevel / Solidify).

Usage:
  blender --background --python scripts/build_scene.py -- --case-dir <case>
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path

# Agent sets this per pass. Init stays blockout on an empty scene.
SCULPT_PASS = "blockout"
# True until Agent adds mass-* from reference (init / reset must keep True).
EMPTY_SCENE = True

PASS_ORDER = (
    "blockout",
    "structural-pass",
    "form-refinement",
    "material-pass",
)


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    if argv is None:
        argv = sys.argv[1:]
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--case-dir", required=True)
    return p.parse_args(argv)


def _clear_scene(bpy) -> None:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for block in list(bpy.data.meshes):
        if block.users == 0:
            bpy.data.meshes.remove(block)
    for block in list(bpy.data.materials):
        if block.users == 0:
            bpy.data.materials.remove(block)


def build(case_dir: Path) -> dict:
    import bpy

    case_dir = case_dir.resolve()
    exports = case_dir / "exports"
    reviews = case_dir / "reviews"
    exports.mkdir(parents=True, exist_ok=True)
    reviews.mkdir(parents=True, exist_ok=True)

    pass_id = SCULPT_PASS if SCULPT_PASS in PASS_ORDER else "blockout"
    _clear_scene(bpy)

    # Empty playground: light + camera only. No mass-podium / mass-tower.
    bpy.ops.object.light_add(type="SUN", location=(20, -30, 40))
    sun = bpy.context.active_object
    sun.name = "sun"
    sun.data.energy = 3.0

    bpy.ops.object.camera_add(location=(40, -55, 28))
    cam = bpy.context.active_object
    cam.name = "render-cam"
    cam.rotation_euler = (math.radians(62), 0.0, math.radians(35))
    bpy.context.scene.camera = cam

    scene = bpy.context.scene
    scene["SCULPT_PASS"] = pass_id
    scene["EMPTY_SCENE"] = bool(EMPTY_SCENE)

    names: list[str] = []

    glb = exports / "model.glb"
    bpy.ops.export_scene.gltf(
        filepath=str(glb),
        export_format="GLB",
        use_selection=False,
        export_apply=True,
        export_image_format="AUTO",
    )

    blend = exports / "model.blend"
    try:
        bpy.ops.wm.save_as_mainfile(filepath=str(blend), check_existing=False)
    except Exception as blend_exc:
        print("WARN: save model.blend failed:", blend_exc)
        blend = None

    renders = case_dir / "renders"
    renders.mkdir(parents=True, exist_ok=True)
    still = renders / "blender-preview.png"
    # Headless / old Mesa often segfaults on EEVEE (SSBO limits). Prefer Cycles CPU,
    # then Workbench; if all fail, write a tiny placeholder so the UI can proceed.
    rendered = False
    try:
        scene.render.resolution_x = 960
        scene.render.resolution_y = 720
        scene.render.filepath = str(still)
        scene.render.image_settings.file_format = "PNG"
        engines = [
            (
                "CYCLES",
                lambda: (
                    setattr(scene.cycles, "device", "CPU"),
                    setattr(scene.cycles, "samples", 16),
                ),
            ),
            ("BLENDER_WORKBENCH", None),
        ]
        for eng, prep in engines:
            try:
                scene.render.engine = eng
                if prep:
                    prep()
                bpy.ops.render.render(write_still=True)
                if still.is_file() and still.stat().st_size > 2048:
                    rendered = True
                    break
            except Exception as render_exc:
                print(f"WARN: preview via {eng} failed:", render_exc)
    except Exception as render_exc:
        print("WARN: blender-preview render failed:", render_exc)
    if not rendered:
        # 1x1 PNG (valid, >0 bytes); ensureBlenderPreviewArtifacts may replace later.
        still.write_bytes(
            bytes.fromhex(
                "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489"
                "0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082"
            )
        )
        print("WARN: wrote placeholder blender-preview.png (no GPU/CPU render)")

    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    (reviews / "sculpt-pass.json").write_text(
        json.dumps(
            {
                "schema": "img2thingjs.sculpt-pass.v1",
                "backend": "blender",
                "workflow": "img2blender",
                "sculptPass": pass_id,
                "emptyScene": True,
                "updatedAt": now,
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    doc = {
        "schema": "img2thingjs.blender-build.v1",
        "ok": glb.is_file(),
        "workflow": "img2blender",
        "glb": "exports/model.glb",
        "blend": "exports/model.blend" if blend and Path(blend).is_file() else None,
        "sculptPass": pass_id,
        "emptyScene": True,
        "objectNames": names,
        "materialHung": [],
        "objectCount": 0,
        "envelope": None,
        "templateDefaultEnvelope": False,
        "booleanCutCount": 0,
        "facadeCount": 0,
        "updatedAt": now,
        "note": "Empty starter — Agent builds massing from reference; no default podium/tower.",
    }
    (reviews / "blender-build.json").write_text(
        json.dumps(doc, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(
        "BLENDER_BUILD_OK",
        glb,
        "pass=",
        pass_id,
        "workflow=img2blender empty=1",
    )
    return doc


def main() -> int:
    args = _parse_args()
    case_dir = Path(args.case_dir)
    if not case_dir.is_dir():
        print(f"ERROR: case dir not found: {case_dir}", file=sys.stderr)
        return 2
    geom_src = Path(__file__).resolve().parent / "geom_ops.py"
    geom_dst = case_dir / "scripts" / "geom_ops.py"
    if geom_src.is_file() and not geom_dst.is_file():
        geom_dst.write_bytes(geom_src.read_bytes())
    try:
        doc = build(case_dir)
    except Exception as e:
        print(f"ERROR: {e}", file=sys.stderr)
        return 1
    return 0 if doc.get("ok") else 1


if __name__ == "__main__":
    code = main()
    # Hard-exit: Blender 4.x teardown on headless Mesa can still SIGSEGV after a
    # successful export (EEVEE/GPU init). os._exit skips that teardown.
    import os

    os._exit(code)

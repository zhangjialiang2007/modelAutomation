#!/usr/bin/env python3
"""Model pass: build Blender scene ONLY from reviews/cad-drawing-brief.json.

Requires Analyze brief.status=ready (semantics merged). Does not invent
floor count / plan sizes outside the brief.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from textwrap import dedent

from drawing_brief import build_drawing_brief


def _load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def _plates_from_brief(brief: dict) -> list[dict]:
    building = brief.get("building") or {}
    storey = float(building.get("storeyHeightM") or 3.0)
    storey = max(2.4, min(4.5, storey))
    plates: list[dict] = []
    for f in sorted(brief.get("floors") or [], key=lambda x: int(x.get("level") or 0)):
        lv = int(f.get("level") or 0)
        if lv < 1:
            continue
        bb = f.get("bbox") or {}
        fp = f.get("footprint") or {}
        poly = fp.get("polygonLocal") or []
        w = float(bb.get("width") or 0)
        d = float(bb.get("depth") or 0)
        if (not poly or len(poly) < 3) and (w < 0.5 or d < 0.5):
            continue
        if not poly or len(poly) < 3:
            poly = [
                [-w / 2, -d / 2],
                [w / 2, -d / 2],
                [w / 2, d / 2],
                [-w / 2, d / 2],
            ]
        openings = f.get("openings") or {}
        plates.append(
            {
                "level": lv,
                "label": f.get("label") or f"L{lv}",
                "clusterId": f.get("clusterId"),
                "w": round(w, 3),
                "d": round(d, 3),
                "poly": [[round(float(p[0]), 3), round(float(p[1]), 3)] for p in poly],
                "z0": round((lv - 1) * storey, 3),
                "h": round(storey, 3),
                "windowBand": openings.get("windowBand", True) is not False,
                "entryRecessM": float(openings.get("entryRecessM") or 0),
                "balcony": bool(openings.get("balcony")),
            }
        )
    return plates


def generate_exterior_scene(case_dir: Path) -> Path:
    case_dir = Path(case_dir)
    brief_path = case_dir / "reviews" / "cad-drawing-brief.json"
    analysis_path = case_dir / "reviews" / "cad-analysis.json"
    if not analysis_path.is_file():
        raise FileNotFoundError(
            "缺少 reviews/cad-analysis.json：先 derive_cad_semantics 做 LLM 读图分析"
        )
    # Always rebuild brief so model consumes latest analyze artifacts
    brief = build_drawing_brief(case_dir, require_semantics=True)
    if brief.get("status") != "ready":
        raise ValueError(
            f"drawing brief 未就绪 status={brief.get('status')}；先完成 Analyze（derive_cad_semantics）"
        )

    plates = _plates_from_brief(brief)
    if not plates:
        raise ValueError("brief 无可用楼层板")

    building = brief.get("building") or {}
    env_doc = brief.get("envelope") or {}
    # Prefer LLM modelingPlan from analysis (merged into brief or sidecar)
    analysis = _load_json(analysis_path)
    plan = analysis.get("modelingPlan") or brief.get("modelingPlan") or {}
    if analysis.get("conclusions"):
        brief["conclusions"] = analysis.get("conclusions")
    if analysis.get("summary"):
        brief["summary"] = analysis.get("summary")
    if not (plan.get("steps") or analysis.get("conclusions")):
        raise ValueError(
            "cad-analysis 缺少 modelingPlan.steps / conclusions：请 force 重跑 derive"
        )

    entry = str(plan.get("entrySide") or building.get("entrySide") or "south").lower()
    if entry not in ("north", "south", "east", "west"):
        entry = "south"
    entry_recess = max(
        0.2,
        min(1.2, float(plan.get("entryRecessM") or building.get("entryRecessM") or 0.55)),
    )
    window_band_global = (
        plan.get("windowBand", building.get("windowBand", True)) is not False
    )
    balcony_global = bool(
        plan.get("balcony")
        if plan.get("balcony") is not None
        else building.get("balcony")
    )
    plan_steps = list(plan.get("steps") or [])
    plan_strategy = str(plan.get("strategy") or "stack-per-floor-hull")

    total_h = round(max(p["z0"] + p["h"] for p in plates), 3)
    max_w = float(env_doc.get("w") or max(p["w"] for p in plates))
    max_d = float(env_doc.get("d") or max(p["d"] for p in plates))

    def _py_lit(obj: object) -> str:
        """JSON → Python literal (true/false/null → True/False/None)."""
        return (
            json.dumps(obj, ensure_ascii=False)
            .replace("true", "True")
            .replace("false", "False")
            .replace("null", "None")
        )

    case_hint = str(case_dir.name)
    plates_lit = _py_lit(plates)
    env = {
        "w": round(max_w, 3),
        "d": round(max_d, 3),
        "h": total_h,
        "cx": 0.0,
        "cy": 0.0,
        "floors": len(plates),
    }
    env_lit = _py_lit(env)

    script = dedent(
        f'''\
        # Auto-generated from cad-drawing-brief (Analyze→Model). Do not invent plan sizes.
        import bpy
        import bmesh
        from mathutils import Vector

        SCULPT_PASS = "cad-structure"
        CASE_HINT = {case_hint!r}
        PLAN_STRATEGY = {plan_strategy!r}
        PLAN_STEPS = {_py_lit(plan_steps)}
        bpy.context.scene["SCULPT_PASS"] = SCULPT_PASS
        bpy.context.scene["EMPTY_SCENE"] = False
        bpy.context.scene["CAD_FLOOR_EXPLODE"] = True
        bpy.context.scene["CAD_FROM_BRIEF"] = True
        bpy.context.scene["CAD_FROM_ANALYSIS"] = True
        bpy.context.scene["CAD_PLAN_STRATEGY"] = PLAN_STRATEGY

        for obj in list(bpy.data.objects):
            if obj.type == "MESH":
                bpy.data.objects.remove(obj, do_unlink=True)

        PLATES = {plates_lit}
        ENV = {env_lit}
        ENTRY = {entry!r}
        WINDOW_BAND = {str(window_band_global)}
        ENTRY_RECESS = {entry_recess}
        BALCONY = {str(balcony_global)}
        SLAB_T = 0.18


        def ensure_collection(name: str):
            col = bpy.data.collections.get(name)
            if col is None:
                col = bpy.data.collections.new(name)
                bpy.context.scene.collection.children.link(col)
            return col


        def add_box(name, size, loc, col):
            mesh = bpy.data.meshes.new(name + "-mesh")
            obj = bpy.data.objects.new(name, mesh)
            col.objects.link(obj)
            bm = bmesh.new()
            bmesh.ops.create_cube(bm, size=1.0)
            bm.to_mesh(mesh)
            bm.free()
            obj.scale = size
            obj.location = loc
            bpy.context.view_layer.objects.active = obj
            obj.select_set(True)
            bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
            obj.select_set(False)
            return obj


        def add_poly_extrude(name, poly_xy, z0, h, col):
            if len(poly_xy) < 3:
                raise ValueError("polygon needs ≥3 verts")
            mesh = bpy.data.meshes.new(name + "-mesh")
            obj = bpy.data.objects.new(name, mesh)
            col.objects.link(obj)
            bm = bmesh.new()
            verts = [bm.verts.new((float(p[0]), float(p[1]), float(z0))) for p in poly_xy]
            bm.verts.ensure_lookup_table()
            try:
                face = bm.faces.new(verts)
            except ValueError:
                xs = [float(p[0]) for p in poly_xy]
                ys = [float(p[1]) for p in poly_xy]
                w = max(xs) - min(xs)
                d = max(ys) - min(ys)
                bm.free()
                return add_box(
                    name,
                    (max(w, 0.5), max(d, 0.5), h),
                    (0.0, 0.0, z0 + h * 0.5),
                    col,
                )
            ret = bmesh.ops.extrude_face_region(bm, geom=[face])
            extruded = [v for v in ret["geom"] if isinstance(v, bmesh.types.BMVert)]
            bmesh.ops.translate(bm, verts=extruded, vec=(0.0, 0.0, float(h)))
            bm.normal_update()
            bm.to_mesh(mesh)
            bm.free()
            mesh.update()
            return obj


        def boolean_diff(host, cutter):
            mod = host.modifiers.new(name="CAD_BOOL", type="BOOLEAN")
            mod.operation = "DIFFERENCE"
            mod.object = cutter
            bpy.context.view_layer.objects.active = host
            try:
                bpy.ops.object.modifier_apply(modifier=mod.name)
            except Exception:
                pass
            try:
                bpy.data.objects.remove(cutter, do_unlink=True)
            except Exception:
                pass


        def cut_window_band(host, W, D, z0, h, side="south"):
            band_h = min(1.35, h * 0.42)
            band_z = z0 + min(h * 0.48, max(1.15, h * 0.38))
            depth = 0.28
            if side in ("south", "north"):
                y = (-D * 0.5 + depth * 0.5) if side == "south" else (D * 0.5 - depth * 0.5)
                for dx, ww in ((-W * 0.22, W * 0.28), (W * 0.22, W * 0.28)):
                    cutter = add_box(
                        "cad-win-tmp",
                        (max(ww, 0.8), depth + 0.06, band_h),
                        (dx, y, band_z),
                        mass_col,
                    )
                    boolean_diff(host, cutter)
            else:
                x = (W * 0.5 - depth * 0.5) if side == "east" else (-W * 0.5 + depth * 0.5)
                for dy, dd in ((-D * 0.2, D * 0.26), (D * 0.2, D * 0.26)):
                    cutter = add_box(
                        "cad-win-tmp",
                        (depth + 0.06, max(dd, 0.8), band_h),
                        (x, dy, band_z),
                        mass_col,
                    )
                    boolean_diff(host, cutter)


        mass_col = ensure_collection("CAD_Mass")
        site_col = ensure_collection("CAD_Site")

        for p in PLATES:
            lv = int(p["level"])
            W, D, H = float(p["w"]), float(p["d"]), float(p["h"])
            z0 = float(p["z0"])
            poly = p.get("poly") or []
            name = f"mass-floor-{{lv:02d}}"
            host = add_poly_extrude(name, poly, z0, H, mass_col)

            do_win = WINDOW_BAND and (p.get("windowBand", True) is not False)
            if do_win:
                cut_window_band(host, W, D, z0, H, side=ENTRY)
                cut_window_band(host, W, D, z0, H, side="east")

            recess = float(p.get("entryRecessM") or 0) or (ENTRY_RECESS if lv == 1 else 0)
            if lv == 1 and recess > 0:
                cut_w = min(W, D) * 0.32
                cut_h = min(2.6, H * 0.72)
                cut_d = recess
                if ENTRY == "south":
                    cloc = (0.0, -D * 0.5 + cut_d * 0.5, z0 + cut_h * 0.5)
                    csize = (cut_w, cut_d + 0.08, cut_h)
                elif ENTRY == "north":
                    cloc = (0.0, D * 0.5 - cut_d * 0.5, z0 + cut_h * 0.5)
                    csize = (cut_w, cut_d + 0.08, cut_h)
                elif ENTRY == "east":
                    cloc = (W * 0.5 - cut_d * 0.5, 0.0, z0 + cut_h * 0.5)
                    csize = (cut_d + 0.08, cut_w, cut_h)
                else:
                    cloc = (-W * 0.5 + cut_d * 0.5, 0.0, z0 + cut_h * 0.5)
                    csize = (cut_d + 0.08, cut_w, cut_h)
                cutter = add_box("cad-entry-cut", csize, cloc, mass_col)
                boolean_diff(host, cutter)

            if (BALCONY or p.get("balcony")) and lv >= 2:
                bal_d = 1.15
                bal_w = min(W * 0.45, 4.5)
                if ENTRY == "south":
                    add_box(
                        f"mass-balcony-{{lv:02d}}",
                        (bal_w, bal_d, 0.22),
                        (0.0, -D * 0.5 - bal_d * 0.4, z0 + 0.12),
                        mass_col,
                    )
                elif ENTRY == "north":
                    add_box(
                        f"mass-balcony-{{lv:02d}}",
                        (bal_w, bal_d, 0.22),
                        (0.0, D * 0.5 + bal_d * 0.4, z0 + 0.12),
                        mass_col,
                    )

        top = max(p["z0"] + p["h"] for p in PLATES)
        rw = float(ENV["w"]) + 0.5
        rd = float(ENV["d"]) + 0.5
        add_box("mass-roof", (rw, rd, 0.28), (0.0, 0.0, top + 0.14), mass_col)

        add_box(
            "floor",
            (float(ENV["w"]) + 0.8, float(ENV["d"]) + 0.8, SLAB_T),
            (0.0, 0.0, -SLAB_T * 0.5),
            site_col,
        )

        if "Sun" not in bpy.data.objects:
            light_data = bpy.data.lights.new(name="Sun", type="SUN")
            light_data.energy = 3.2
            light_obj = bpy.data.objects.new(name="Sun", object_data=light_data)
            bpy.context.scene.collection.objects.link(light_obj)
            light_obj.rotation_euler = (0.85, 0.15, 0.35)

        span = max(float(ENV["w"]), float(ENV["d"]), float(ENV["h"]), 5.0)
        if "Camera" not in bpy.data.objects:
            cam_data = bpy.data.cameras.new(name="Camera")
            cam = bpy.data.objects.new("Camera", cam_data)
            bpy.context.scene.collection.objects.link(cam)
        else:
            cam = bpy.data.objects["Camera"]
        cam.location = (span * 1.05, -span * 1.25, float(ENV["h"]) * 0.55 + span * 0.25)
        direction = Vector((0.0, 0.0, float(ENV["h"]) * 0.35)) - cam.location
        cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        cam.data.clip_start = 0.1
        cam.data.clip_end = max(span * 20.0, 500.0)
        bpy.context.scene.camera = cam

        print(
            "CAD2BLENDER_FROM_ANALYSIS_OK",
            "strategy",
            PLAN_STRATEGY,
            "steps",
            len(PLAN_STEPS),
            "plates",
            len(PLATES),
            "H",
            ENV["h"],
            "maxFoot",
            ENV["w"],
            ENV["d"],
        )
        '''
    )

    out = case_dir / "scripts" / "build_scene.py"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(script, encoding="utf-8")

    gate = {
        "schema": "cad2blender.gate.v1",
        "pass": "cad-structure",
        "mode": "from-analysis-plan",
        "brief": str(brief_path),
        "analysis": str(case_dir / "reviews" / "cad-analysis.json"),
        "modelingPlan": plan,
        "conclusions": brief.get("conclusions") or [],
        "plates": [
            {
                "level": p["level"],
                "label": p["label"],
                "clusterId": p["clusterId"],
                "w": p["w"],
                "d": p["d"],
                "vertexCount": len(p.get("poly") or []),
                "z0": p["z0"],
                "h": p["h"],
            }
            for p in plates
        ],
        "envelope": env,
        "ok": True,
        "reasons": [],
    }
    (case_dir / "reviews" / "cad-gate.json").write_text(
        json.dumps(gate, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    # Mark brief consumed by model
    brief["phase"] = "model"
    from datetime import datetime, timezone

    brief["modeledAt"] = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    brief_path.write_text(json.dumps(brief, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    man_path = case_dir / "reviews" / "cad-manifest.json"
    if man_path.is_file():
        man = _load_json(man_path)
        man["pass"] = "cad-structure"
        man["villaPlates"] = len(plates)
        man["footprintMode"] = "drawing-brief"
        man_path.write_text(json.dumps(man, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return out


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--case-dir", required=True)
    args = p.parse_args(argv)
    try:
        out = generate_exterior_scene(Path(args.case_dir))
    except Exception as e:
        print(f"CAD_EXTERIOR_FAIL {e}", file=sys.stderr)
        return 2
    print("CAD_EXTERIOR_OK", out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

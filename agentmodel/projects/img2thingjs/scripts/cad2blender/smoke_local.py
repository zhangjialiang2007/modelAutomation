#!/usr/bin/env python3
"""本机 CAD2Blender P0 冒烟（不经过 OPC / 建模机）。

用法:
  python projects/img2thingjs/scripts/cad2blender/smoke_local.py
  python .../smoke_local.py --cad path/to/plan.dxf
  set BLENDER_PATH=... && python .../smoke_local.py --blender
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]  # projects/img2thingjs
FIXTURE = HERE / "fixtures" / "simple_plan.dxf"


def run_pipeline(case_dir: Path, cad: Path) -> dict:
    sys.path.insert(0, str(HERE))
    from run_pipeline import run

    return run(case_dir, cad)


def find_blender() -> str | None:
    env = (os.environ.get("BLENDER_PATH") or "").strip()
    if env:
        p = Path(env)
        if p.is_file():
            return str(p)
        if p.is_dir():
            hit = p / "blender.exe"
            if hit.is_file():
                return str(hit)
    for c in (
        r"D:\Blender\blender.exe",
        r"E:\Blender43\blender.exe",
        r"C:\Program Files\Blender Foundation\Blender 4.2\blender.exe",
        r"C:\Program Files\Blender Foundation\Blender 4.1\blender.exe",
        shutil.which("blender") or "",
    ):
        if c and Path(c).is_file():
            return c
    return None


def try_blender(case_dir: Path) -> dict:
    exe = find_blender()
    if not exe:
        return {
            "ok": False,
            "skipped": True,
            "reason": "未找到 blender.exe（可设 BLENDER_PATH，或安装到 D:\\Blender）",
        }
    script = case_dir / "scripts" / "build_scene.py"
    if not script.is_file():
        return {"ok": False, "skipped": False, "reason": "缺少 build_scene.py"}
    wrap = case_dir / "reviews" / "_smoke_run_build.py"
    wrap.write_text(
        f"""
import bpy
from pathlib import Path
CASE = Path(r{str(case_dir)!r})
SCRIPT = CASE / "scripts" / "build_scene.py"
BLEND = CASE / "exports" / "model.blend"
GLB = CASE / "exports" / "model.glb"
BLEND.parent.mkdir(parents=True, exist_ok=True)
src = SCRIPT.read_text(encoding="utf-8")
exec(compile(src, str(SCRIPT), "exec"), {{"__name__": "__main__", "__file__": str(SCRIPT)}})
bpy.ops.wm.save_as_mainfile(filepath=str(BLEND), check_existing=False)
bpy.ops.export_scene.gltf(filepath=str(GLB), export_format="GLB", use_selection=False, export_apply=True)
print("SMOKE_GLB", GLB.stat().st_size if GLB.is_file() else 0)
""",
        encoding="utf-8",
    )
    proc = subprocess.run(
        [exe, "--background", "--python", str(wrap)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=300,
    )
    glb = case_dir / "exports" / "model.glb"
    ok = proc.returncode == 0 and glb.is_file() and glb.stat().st_size > 200
    return {
        "ok": ok,
        "skipped": False,
        "exitCode": proc.returncode,
        "glbBytes": glb.stat().st_size if glb.is_file() else 0,
        "stdoutTail": (proc.stdout or "")[-800:],
        "stderrTail": (proc.stderr or "")[-800:],
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cad", default=str(FIXTURE), help="DXF/DWG path")
    ap.add_argument(
        "--case",
        default="",
        help="case 名；默认 cad-smoke-<timestamp>",
    )
    ap.add_argument(
        "--user",
        default="admin",
        help="workspace 用户目录，默认 admin",
    )
    ap.add_argument(
        "--blender",
        action="store_true",
        help="若设置 BLENDER_PATH 则尝试导出 GLB",
    )
    args = ap.parse_args()

    cad = Path(args.cad)
    if not cad.is_file():
        if not FIXTURE.is_file():
            subprocess.check_call([sys.executable, str(HERE / "fixtures" / "_make_simple_plan.py")])
        cad = FIXTURE
        print("using fixture", cad)

    case_name = (args.case or f"cad-smoke-{int(time.time())}").strip()
    case_dir = ROOT / "workspace" / args.user / case_name
    if case_dir.exists():
        shutil.rmtree(case_dir)
    case_dir.mkdir(parents=True)

    # minimal case markers
    (case_dir / "reviews").mkdir(parents=True, exist_ok=True)
    (case_dir / "reviews" / "project-kind.json").write_text(
        json.dumps(
            {
                "schema": "img2thingjs.project-kind.v1",
                "kind": "cad",
                "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    (case_dir / "reviews" / "modeling-backend.json").write_text(
        json.dumps(
            {"schema": "img2thingjs.modeling-backend.v1", "backend": "blender"},
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )

    print("CASE", case_dir)
    info = run_pipeline(case_dir, cad)
    print("PIPELINE", json.dumps(info, ensure_ascii=False))

    blender_info = {"ok": False, "skipped": True, "reason": "未传 --blender"}
    if args.blender:
        blender_info = try_blender(case_dir)
        print("BLENDER", json.dumps(blender_info, ensure_ascii=False))

    summary = {
        "ok": bool(info.get("ok"))
        and (blender_info.get("skipped") or blender_info.get("ok")),
        "case": case_name,
        "caseDir": str(case_dir),
        "wallCount": info.get("wallCount"),
        "script": info.get("script"),
        "preview": info.get("preview"),
        "glb": str(case_dir / "exports" / "model.glb")
        if (case_dir / "exports" / "model.glb").is_file()
        else None,
        "blender": blender_info,
        "note": "本机冒烟，未走 OPC / Father / 建模机",
    }
    print("SMOKE_SUMMARY", json.dumps(summary, ensure_ascii=False, indent=2))
    return 0 if summary["ok"] else 2


if __name__ == "__main__":
    raise SystemExit(main())

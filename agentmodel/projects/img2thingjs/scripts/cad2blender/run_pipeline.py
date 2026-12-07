#!/usr/bin/env python3
"""CAD Analyze-only: parse → cluster → drawing brief.

NEVER builds mass / GLB here — even if cad-semantics already exists.
Model only via continue → generate_exterior_scene (after LLM analysis).
--force-exterior is smoke-only and still requires explicit flag.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

from cluster_units import cluster_manifest
from convert_dwg import convert_dwg_to_dxf
from drawing_brief import build_drawing_brief
from parse_dxf import parse_dxf_to_manifest


def run(case_dir: Path, cad_path: Path, force_exterior: bool = False) -> dict:
    case_dir = case_dir.resolve()
    cad_path = cad_path.resolve()
    cad_dir = case_dir / "cad"
    cad_dir.mkdir(parents=True, exist_ok=True)
    if cad_path.suffix.lower() == ".dwg":
        shutil.copy2(cad_path, cad_dir / "source.dwg")
    elif cad_path.suffix.lower() == ".dxf":
        if cad_path != (cad_dir / "source.dxf").resolve():
            shutil.copy2(cad_path, cad_dir / "source.dxf")
    dxf_out = cad_dir / "source.dxf"
    convert_dwg_to_dxf(cad_path, dxf_out)
    man = parse_dxf_to_manifest(dxf_out, case_dir)
    if int(man.get("wallCount") or 0) < 1:
        raise RuntimeError("解析后墙段为 0，请检查图层或改传更干净的平面 DXF")

    clusters = cluster_manifest(case_dir)
    # Analyze: always write drawing brief (partial until LLM analysis)
    brief = build_drawing_brief(case_dir, require_semantics=False)

    analysis_path = case_dir / "reviews" / "cad-analysis.json"
    sem_path = case_dir / "reviews" / "cad-semantics.json"
    has_analysis = analysis_path.is_file()
    has_sem = sem_path.is_file()
    # Need LLM derive unless analysis was written by real LLM (source=llm)
    analysis_src = ""
    if has_analysis:
        try:
            analysis_src = str(
                json.loads(analysis_path.read_text(encoding="utf-8")).get("source")
                or ""
            )
        except Exception:
            analysis_src = ""
    llm_ready = has_analysis and has_sem and analysis_src == "llm"
    needs_semantics = not llm_ready

    script = None
    verify = None
    # Default: STOP after Analyze. Never auto-model on re-run.
    if force_exterior:
        if not has_sem:
            _bootstrap_semantics(case_dir, clusters)
            has_sem = True
        from generate_exterior_scene import generate_exterior_scene
        from verify_against_brief import verify_against_brief

        brief = build_drawing_brief(case_dir, require_semantics=True)
        script = generate_exterior_scene(case_dir)
        verify = verify_against_brief(case_dir)

    return {
        "ok": False if needs_semantics else bool(force_exterior and script),
        "needsSemantics": needs_semantics,
        "needsAnalysis": needs_semantics,
        "phase": "model" if script else "analyze",
        "briefStatus": brief.get("status"),
        "analysisSource": analysis_src or None,
        "wallCount": man["wallCount"],
        "clusterCount": clusters.get("clusterCount"),
        "defaultClusterId": clusters.get("defaultClusterId"),
        "bbox": man["bbox"],
        "script": str(script) if script else None,
        "dxf": str(dxf_out),
        "preview": str(case_dir / "renders" / "cad-preview.png"),
        "clusters": str(case_dir / "reviews" / "cad-clusters.json"),
        "brief": str(case_dir / "reviews" / "cad-drawing-brief.json"),
        "next": (
            "smoke-only modeled"
            if script
            else "derive_cad_semantics（LLM 读图→结论+方案并汇报）→ continue_cad2blender_case"
        ),
        "verifyOk": None if verify is None else bool(verify.get("ok")),
    }


def _bootstrap_semantics(case_dir: Path, clusters: dict) -> None:
    """Deterministic fallback: one building from floor-sheet titles (not N units)."""
    building = clusters.get("building") or {}
    cid = building.get("primaryClusterId") or clusters.get("defaultClusterId")
    cluster = next(
        (c for c in (clusters.get("clusters") or []) if c.get("id") == cid),
        (clusters.get("clusters") or [None])[0],
    )
    if not cluster:
        raise RuntimeError("无可用 cluster 写 bootstrap semantics")
    bb = cluster["bbox"]
    w, d = float(bb["width"]), float(bb["depth"])
    floors = int(building.get("floorCount") or 1)
    floors = max(1, min(40, floors))
    storey = 3.0
    labels = [f.get("label") for f in (building.get("floors") or [])]
    doc = {
        "schema": "cad2blender.semantics.v1",
        "mode": building.get("mode") or "multi-floor-sheets",
        "selectedClusterId": cluster["id"],
        "floors": floors,
        "storeyHeightM": storey,
        "wallHeightM": storey,
        "massEnvelope": {
            "w": round(w, 3),
            "d": round(d, 3),
            "h": round(floors * storey, 3),
        },
        "facadeHints": {
            "entrySide": "south",
            "windowBand": True,
            "entryRecessM": 0.45,
            "balcony": False,
        },
        "omitInteriorWalls": True,
        "floorLabels": labels,
        "source": "bootstrap-floor-sheets",
        "note": building.get("note")
        or "图名叠层：一栋楼多层平面，不是多户",
    }
    out = case_dir / "reviews" / "cad-semantics.json"
    out.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--case-dir", required=True)
    p.add_argument("--cad", required=True, help=".dxf or .dwg")
    p.add_argument(
        "--force-exterior",
        action="store_true",
        help="Bootstrap semantics from default cluster (smoke / no LLM)",
    )
    args = p.parse_args(argv)
    try:
        info = run(Path(args.case_dir), Path(args.cad), force_exterior=args.force_exterior)
    except Exception as e:
        print(f"CAD_PIPELINE_FAIL {e}", file=sys.stderr)
        return 2
    if info.get("needsSemantics"):
        print("CAD_PIPELINE_NEED_SEMANTICS", info)
        return 0
    print("CAD_PIPELINE_OK", info)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

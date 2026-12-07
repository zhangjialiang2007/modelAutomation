#!/usr/bin/env python3
"""Geometry hygiene gate for ThingJS factories (createThingModel.js).

Catches:
  - orange-atrium / hex-bay: Extrude + rotated thin Boxes + angled facade fans
  - terracotta-blue-atrium / GLB: mass-* with style.image + coplanar facade-* overlays
    (duplicate parallel walls on export)

This is a **static** check on factory source — run after codegen / refine, before
claiming a visual pass done.

Usage:
  python forge/stage4_review/check_geometry_hygiene.py workspace/<case>/src/createThingModel.js
  python forge/stage4_review/check_geometry_hygiene.py path/to/createThingModel.js --json out.json
  python forge/stage4_review/check_geometry_hygiene.py path/to/createThingModel.js --warn-only

Exit 1 when any error-severity finding remains (unless --warn-only).
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any


ANGLE_ASSIGN_RE = re.compile(
    r"""(?:nodes\s*\[\s*['\"]([^'\"]+)['\"]\s*\]|(\w+))\s*\.angles\s*=\s*\[\s*([^,\]]+)\s*,\s*([^,\]]+)\s*,\s*([^,\]]+)\s*\]""",
    re.MULTILINE,
)

OVERLAY_NAME_RE = re.compile(
    r"(facet|wedge|shard|fin-box|louver-box|bay-side|hex-[a-z]-facet|"
    r"facade-[a-z0-9-]+-f[lr]|facade-[a-z0-9-]+-side)",
    re.IGNORECASE,
)

FACET_STACK_RE = re.compile(
    r"hex-[a-z0-9_-]*facet|bay-[a-z0-9_-]*facet|pod-[a-z0-9_-]*facet",
    re.IGNORECASE,
)

ANGLED_GLASS_PAIR_RE = re.compile(
    r"""['\"]facade-[a-z0-9-]+-f[lr]['\"]""",
    re.IGNORECASE,
)

RECT_HEX_ROOF_BOX_RE = re.compile(
    r"""boxAt\s*\(\s*[^;]{0,200}['\"]hex-roof-[ab]['\"]"""
    r"""|new\s+THING\.Box\s*\([^;]{0,200}['\"]hex-roof-[ab]['\"]""",
    re.IGNORECASE | re.DOTALL,
)

FACAD_FRONT_RE = re.compile(
    r"""['\"]facade-[a-z0-9-]*(?:front|hex-[ab])['\"]""",
    re.IGNORECASE,
)
FACAD_REAR_RE = re.compile(
    r"""['\"]facade-[a-z0-9-]*(?:rear|back)['\"]""",
    re.IGNORECASE,
)

MASS_NAME_RE = re.compile(
    r"""['\"]((?:mass|body|shell|volume|wing|tower|podium|annex)-[a-z0-9-]+)['\"]""",
    re.IGNORECASE,
)
FACAD_ANY_RE = re.compile(
    r"""['\"](facade-[a-z0-9-]+)['\"]""",
    re.IGNORECASE,
)
GLASS_VOL_RE = re.compile(
    r"""['\"]((?:glass|glazing|curtain)-(?:atrium|core|bay|wall|panel|volume)[a-z0-9-]*)['\"]""",
    re.IGNORECASE,
)
IMAGE_PROP_RE = re.compile(r"""\bimage\s*:""", re.IGNORECASE)
FACEMAP_RE = re.compile(r"""faceMap\s*\(""", re.IGNORECASE)


def _block_has_image(source: str, name: str, window: int = 600) -> bool:
    """True if style.image / faceMap appears near a quoted node name."""
    pat = re.compile(re.escape(f"'{name}'") + "|" + re.escape(f'"{name}"'))
    for m in pat.finditer(source):
        start = max(0, m.start() - 120)
        end = min(len(source), m.end() + window)
        chunk = source[start:end]
        if IMAGE_PROP_RE.search(chunk) or FACEMAP_RE.search(chunk):
            return True
    return False


def _parse_num(token: str) -> float | None:
    t = token.strip()
    try:
        return float(t)
    except ValueError:
        return None


def analyze_factory_source(source: str, *, path: str = "createThingModel.js") -> dict[str, Any]:
    findings: list[dict[str, Any]] = []

    yaw_overlays: list[dict[str, Any]] = []
    for m in ANGLE_ASSIGN_RE.finditer(source):
        name = m.group(1) or m.group(2) or ""
        ry = m.group(4)
        yaw = _parse_num(ry)
        if yaw is None:
            continue
        if abs(yaw) >= 8 and OVERLAY_NAME_RE.search(name):
            yaw_overlays.append(
                {
                    "name": name,
                    "yawDeg": yaw,
                    "lineHint": source[: m.start()].count("\n") + 1,
                }
            )

    if len(yaw_overlays) >= 2:
        findings.append(
            {
                "id": "rotated-overlay-stack",
                "severity": "error",
                "defectTag": "messy-volume-stack",
                "message": (
                    f"{len(yaw_overlays)} yaw-rotated overlay nodes "
                    f"({', '.join(o['name'] for o in yaw_overlays[:6])}…) — "
                    "do not fake Extrude facets with rotated thin Boxes; use one Extrude plan + flush texture panels."
                ),
                "evidence": yaw_overlays,
            }
        )
    elif len(yaw_overlays) == 1:
        findings.append(
            {
                "id": "rotated-overlay-single",
                "severity": "warning",
                "defectTag": "messy-volume-stack",
                "message": (
                    f"Yaw-rotated overlay '{yaw_overlays[0]['name']}' "
                    f"(yaw={yaw_overlays[0]['yawDeg']}°). Prefer Extrude plan edges over rotated Boxes."
                ),
                "evidence": yaw_overlays,
            }
        )

    facet_names = sorted(set(FACET_STACK_RE.findall(source)))
    has_extrude = "ExtrudeShape" in source or "extrudeAt(" in source
    if facet_names and has_extrude:
        findings.append(
            {
                "id": "extrude-plus-facet-boxes",
                "severity": "error",
                "defectTag": "messy-volume-stack",
                "message": (
                    "Factory combines ExtrudeShape with facet-* Boxes "
                    f"({', '.join(facet_names[:8])}). One Extrude footprint is enough — "
                    "delete facet Boxes that reinforce the same bay."
                ),
                "evidence": {"facetNames": facet_names},
            }
        )

    fl_fr = ANGLED_GLASS_PAIR_RE.findall(source)
    if len(fl_fr) >= 2:
        findings.append(
            {
                "id": "angled-glass-panel-fan",
                "severity": "error",
                "defectTag": "messy-volume-stack",
                "message": (
                    "Multiple facade-*-fl/fr panels detected — angled glass fans clip Extrude "
                    "walls. Use one flush front panel (parallel to a plan edge) + Extrude sides."
                ),
                "evidence": {"names": sorted(set(fl_fr))},
            }
        )

    if RECT_HEX_ROOF_BOX_RE.search(source) and re.search(
        r"hex-pod|hexPodPoints|extrudeAt\([^\)]*hex", source, re.IGNORECASE
    ):
        findings.append(
            {
                "id": "rect-roof-on-extrude-bay",
                "severity": "warning",
                "defectTag": "roof-plan-mismatch",
                "message": (
                    "Rectangular Box roof on Extrude bay — roof outline will not match "
                    "faceted plan. Prefer thin Extrude with the same selfPlanePoints."
                ),
                "evidence": {},
            }
        )

    mass_names = sorted(set(MASS_NAME_RE.findall(source)))
    facade_names = sorted(set(FACAD_ANY_RE.findall(source)))
    mapped_masses = [n for n in mass_names if _block_has_image(source, n)]
    if mapped_masses and facade_names:
        findings.append(
            {
                "id": "coplanar-facade-stack",
                "severity": "error",
                "defectTag": "duplicate-faces",
                "message": (
                    f"Mapped mass volumes ({', '.join(mapped_masses[:6])}"
                    f"{'…' if len(mapped_masses) > 6 else ''}) plus {len(facade_names)} facade-* "
                    "panel(s). Mass Boxes get maps on all six faces — stacking facade thin panels "
                    "exports as parallel duplicate walls in GLB. Keep mass color-only; one mapped "
                    "panel per elevation. See skill Face Uniqueness / geometry_hygiene.md."
                ),
                "evidence": {
                    "mappedMasses": mapped_masses,
                    "facadePanels": facade_names[:12],
                },
            }
        )

    glass_names = sorted(set(GLASS_VOL_RE.findall(source)))
    mapped_glass = [n for n in glass_names if _block_has_image(source, n)]
    atrium_facades = [
        n for n in facade_names if re.search(r"atrium|glass|curtain", n, re.IGNORECASE)
    ]
    mapped_atrium_facades = [n for n in atrium_facades if _block_has_image(source, n)]
    if mapped_glass and mapped_atrium_facades:
        findings.append(
            {
                "id": "duplicate-glass-faces",
                "severity": "error",
                "defectTag": "duplicate-faces",
                "message": (
                    f"Mapped glass volume(s) ({', '.join(mapped_glass)}) and mapped atrium/glass "
                    f"facade panel(s) ({', '.join(mapped_atrium_facades)}) — keep one glass node "
                    "per opening."
                ),
                "evidence": {
                    "glassVolumes": mapped_glass,
                    "glassFacades": mapped_atrium_facades,
                },
            }
        )

    fronts = FACAD_FRONT_RE.findall(source)
    rears = FACAD_REAR_RE.findall(source)
    if len(fronts) >= 2 and len(rears) == 0:
        findings.append(
            {
                "id": "blank-elevation-rear",
                "severity": "error",
                "defectTag": "blank-elevation",
                "message": (
                    f"Found {len(fronts)} front facade panel(s) but zero facade-*-rear/back — "
                    "unseen elevations must invent from front language (blank backs forbidden). "
                    "See grimoire/feedback/unseen_elevations.md."
                ),
                "evidence": {"fronts": fronts[:8], "rears": rears},
            }
        )
    elif len(fronts) >= 2 and len(rears) < 2:
        findings.append(
            {
                "id": "sparse-elevation-rear",
                "severity": "warning",
                "defectTag": "blank-elevation",
                "message": (
                    f"Only {len(rears)} rear facade panel(s) vs {len(fronts)} front — "
                    "add rear panels for primary volumes (spine / wing / pods)."
                ),
                "evidence": {"fronts": fronts[:8], "rears": rears},
            }
        )

    errors = [f for f in findings if f["severity"] == "error"]
    warnings = [f for f in findings if f["severity"] == "warning"]
    return {
        "path": path,
        "passed": len(errors) == 0,
        "errorCount": len(errors),
        "warningCount": len(warnings),
        "findings": findings,
        "defectTags": sorted({f["defectTag"] for f in findings if f["severity"] == "error"}),
        "rule": "geometry-hygiene",
        "lesson": "grimoire/feedback/geometry_hygiene.md",
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Static geometry hygiene check for createThingModel.js")
    parser.add_argument("factory", type=Path, help="Path to createThingModel.js")
    parser.add_argument("--json", type=Path, default=None, help="Write full report JSON")
    parser.add_argument("--warn-only", action="store_true", help="Always exit 0")
    args = parser.parse_args(argv)

    path = args.factory.expanduser()
    if not path.is_file():
        print(f"FAIL missing factory: {path}", file=sys.stderr)
        return 2

    source = path.read_text(encoding="utf-8")
    report = analyze_factory_source(source, path=str(path))

    if args.json:
        args.json.parent.mkdir(parents=True, exist_ok=True)
        args.json.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    status = "PASS" if report["passed"] else "FAIL"
    print(f"{status} geometry-hygiene {path}")
    for f in report["findings"]:
        print(f"  [{f['severity']}] {f['id']}: {f['message']}")
    if report["defectTags"]:
        print(f"  defectTags: {', '.join(report['defectTags'])}")

    if args.warn_only or report["passed"]:
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())

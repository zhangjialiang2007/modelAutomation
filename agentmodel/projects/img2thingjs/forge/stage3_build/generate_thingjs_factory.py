#!/usr/bin/env python3
"""Generate a ThingJS createThingModel.js factory skeleton from an ObjectSculptSpec."""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

from generate_threejs_factory import (  # type: ignore
    assert_pass_unlocked,
    const_name,
    filter_components_for_pass,
    load_spec,
    pascal_case,
    unlocked_pass,
)


def hex_color(value: Any, fallback: str = "#b8b8b8") -> str:
    if isinstance(value, str) and re.fullmatch(r"#?[0-9a-fA-F]{6}", value.strip()):
        v = value.strip()
        return v if v.startswith("#") else f"#{v}"
    return fallback


def material_color_map(spec: dict[str, Any]) -> dict[str, str]:
    out: dict[str, str] = {}
    mats = spec.get("materials")
    if not isinstance(mats, list):
        return out
    for item in mats:
        if not isinstance(item, dict):
            continue
        mid = str(item.get("id") or "").strip()
        if not mid:
            continue
        color = item.get("baseColor") or item.get("color") or "#b8b8b8"
        out[mid] = hex_color(color)
    return out


def primitive_ctor(prim: str) -> str:
    p = (prim or "box").lower()
    if p in {"sphere", "ellipsoid"}:
        return "sphere"
    if p in {"cylinder", "tube", "cone", "capsule"}:
        return "cylinder"
    return "box"


def emit_part(prim: str, var: str, name: str, color: str, index: int) -> list[str]:
    """Emit ThingJS object using constructor `parent` option (OpenSpec-compatible)."""
    if prim == "sphere":
        r = max(0.2, 0.55 - index * 0.03)
        return [
            f"  {{",
            f"    const r = {r:.3f};",
            f"    const {var} = new THING.Sphere(r, {{",
            f"      parent,",
            f"      name: {json.dumps(name)},",
            f"      position: [0, yCursor + r, 0],",
            f"      style: {{ color: {json.dumps(color)}, roughness: 0.55, metalness: 0.15 }},",
            f"    }});",
            f"    nodes[{json.dumps(name)}] = {var};",
            f"    if (!root) root = {var};",
            f"    yCursor += r * 2 + 0.06;",
            f"  }}",
            "",
        ]
    if prim == "cylinder":
        r = max(0.22, 0.5 - index * 0.03)
        h = 0.35 + (0.15 if index == 0 else 0)
        return [
            f"  {{",
            f"    const r = {r:.3f};",
            f"    const h = {h:.3f};",
            f"    const {var} = new THING.Cylinder(r, r * 0.95, h, {{",
            f"      parent,",
            f"      name: {json.dumps(name)},",
            f"      position: [0, yCursor + h / 2, 0],",
            f"      style: {{ color: {json.dumps(color)}, roughness: 0.45, metalness: 0.35 }},",
            f"    }});",
            f"    nodes[{json.dumps(name)}] = {var};",
            f"    if (!root) root = {var};",
            f"    yCursor += h + 0.06;",
            f"  }}",
            "",
        ]
    sx = max(0.6, 1.6 - index * 0.1)
    sy = 0.45 if index == 0 else 0.28
    sz = max(0.5, 1.1 - index * 0.08)
    return [
        f"  {{",
        f"    const {var} = new THING.Box({sx:.3f}, {sy:.3f}, {sz:.3f}, {{",
        f"      parent,",
        f"      name: {json.dumps(name)},",
        f"      position: [0, yCursor + {sy/2:.3f}, 0],",
        f"      style: {{ color: {json.dumps(color)}, roughness: 0.65, metalness: 0.08 }},",
        f"    }});",
        f"    nodes[{json.dumps(name)}] = {var};",
        f"    if (!root) root = {var};",
        f"    yCursor += {sy:.3f} + 0.06;",
        f"  }}",
        "",
    ]


def emit_factory(spec: dict[str, Any], pass_id: str) -> str:
    target = str(spec.get("targetName") or "ThingObject")
    components = [c for c in (spec.get("componentTree") or []) if isinstance(c, dict)]
    filtered = filter_components_for_pass(spec, components, pass_id)
    colors = material_color_map(spec)
    default_color = next(iter(colors.values()), "#b8b8b8")

    lines: list[str] = [
        "/**",
        f" * img2thingjs factory — {target}",
        f" * pass: {pass_id}",
        " * Generated skeleton — refine with agent vision against the reference.",
        " */",
        "export function createThingModel(app, options = {}) {",
        "  const THING = (typeof window !== 'undefined' && window.THING) ? window.THING : globalThis.THING;",
        "  if (!THING) throw new Error('THING runtime missing');",
        "  const parent = options.parent;",
        "  if (!parent) throw new Error('createThingModel requires options.parent');",
        "",
        "  const nodes = {};",
        "  let root = null;",
        "  let yCursor = 0.05;",
        "",
    ]

    for index, comp in enumerate(filtered[:24]):
        cid = str(comp.get("id") or f"part-{index}")
        var = const_name(cid)
        prim = primitive_ctor(str(comp.get("primitive") or "box"))
        mat_id = str(comp.get("materialId") or comp.get("material") or "")
        color = colors.get(mat_id, default_color)
        lines += emit_part(prim, var, cid, color, index)

    lines += [
        "  if (!root) throw new Error('no components generated');",
        "  root.userData = root.userData || {};",
        "  root.userData.sculptRuntime = {",
        f"    passId: {json.dumps(pass_id)},",
        f"    targetName: {json.dumps(target)},",
        "    nodes,",
        "    materials: {},",
        "  };",
        "  return root;",
        "}",
        "",
        "export function frameThingModelCamera(app, root) {",
        "  if (!app?.camera) return;",
        "  try {",
        "    if (typeof app.camera.flyTo === 'function') {",
        "      app.camera.flyTo({ position: [-4.2, 3.5, 5.2], target: [0, 0.9, 0], duration: 0 });",
        "      return;",
        "    }",
        "  } catch (_) {}",
        "  try {",
        "    app.camera.position = [-4.2, 3.5, 5.2];",
        "    if (typeof app.camera.lookAt === 'function') app.camera.lookAt(0, 0.9, 0);",
        "  } catch (_) {}",
        "}",
        "",
    ]
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("spec", type=Path, help="object-sculpt-spec.json")
    parser.add_argument("--out", type=Path, required=True, help="output createThingModel.js")
    parser.add_argument("--pass-id", default="", help="build pass (default: unlocked)")
    args = parser.parse_args(argv)

    spec = load_spec(args.spec)
    pass_id = args.pass_id.strip() or unlocked_pass(spec)
    assert_pass_unlocked(spec, pass_id)
    source = emit_factory(spec, pass_id)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(source, encoding="utf-8")
    print(json.dumps({"ok": True, "passId": pass_id, "out": str(args.out)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": str(exc)}), file=sys.stderr)
        raise SystemExit(1)

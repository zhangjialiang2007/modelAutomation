#!/usr/bin/env python3
"""Generate createThingModel.js from editor scene JSON (thingjs-mass-editor.v1).

Usage:
  python scripts/generate_factory_from_editor_scene.py \\
    --scene editor/scenes/latest.json \\
    --out workspace/<case>/src/createThingModel.js \\
    --case-name my-case
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parents[1]


def _num(v: Any, default: float = 0.0) -> float:
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def _fmt(v: float) -> str:
    if abs(v - int(v)) < 1e-9:
        return str(int(v))
    s = f"{v:.4f}".rstrip("0").rstrip(".")
    return s or "0"


def _color(obj: dict[str, Any]) -> str:
    c = str(obj.get("color") or "#F2F2F0")
    if not c.startswith("#"):
        c = "#" + c
    return c


def _pos(obj: dict[str, Any]) -> list[float]:
    p = obj.get("position") or [0, 0, 0]
    return [_num(p[0]), _num(p[1]), _num(p[2])]


def _yaw(obj: dict[str, Any]) -> float:
    if obj.get("angles") and isinstance(obj["angles"], list) and len(obj["angles"]) >= 2:
        return _num(obj["angles"][1])
    return _num(obj.get("yaw"))


def emit_object(obj: dict[str, Any], idx: int) -> str:
    oid = str(obj.get("id") or f"mass-{idx}")
    typ = str(obj.get("type") or "box")
    pos = _pos(obj)
    yaw = _yaw(obj)
    color = _color(obj)
    lines: list[str] = []

    if typ == "box":
        w, h, d = _num(obj.get("w"), 1), _num(obj.get("h"), 1), _num(obj.get("d"), 1)
        lines.append(
            f"  const n{idx} = new THING.Box({_fmt(w)}, {_fmt(h)}, {_fmt(d)}, {{"
        )
        lines.append(f"    name: {oid!r}, parent: root,")
        lines.append(
            f"    position: [{_fmt(pos[0])}, {_fmt(pos[1])}, {_fmt(pos[2])}],"
        )
        lines.append(f"    style: {{ color: {color!r}, roughness: 0.85, metalness: 0.02 }},")
        lines.append("  });")
    elif typ == "cylinder":
        r, h = _num(obj.get("radius"), 1), _num(obj.get("height"), 1)
        lines.append("  const n%d = new THING.Cylinder({" % idx)
        lines.append(f"    name: {oid!r}, parent: root,")
        lines.append(f"    radiusTop: {_fmt(r)}, radiusBottom: {_fmt(r)}, height: {_fmt(h)},")
        lines.append(
            f"    position: [{_fmt(pos[0])}, {_fmt(pos[1])}, {_fmt(pos[2])}],"
        )
        lines.append(f"    style: {{ color: {color!r}, roughness: 0.85, metalness: 0.02 }},")
        lines.append("  });")
    elif typ == "extrude":
        pts = obj.get("points") or [[-1, -1], [1, -1], [1, 1], [-1, 1]]
        h = _num(obj.get("height"), 1)
        pts_js = ", ".join(f"[{_fmt(_num(p[0]))}, {_fmt(_num(p[1]))}]" for p in pts)
        lines.append("  const n%d = new THING.ExtrudeShape({" % idx)
        lines.append(f"    name: {oid!r}, parent: root,")
        lines.append(f"    selfPlanePoints: [{pts_js}],")
        lines.append(f"    height: {_fmt(h)},")
        lines.append(
            f"    position: [{_fmt(pos[0])}, {_fmt(pos[1])}, {_fmt(pos[2])}],"
        )
        lines.append(f"    style: {{ color: {color!r}, roughness: 0.85, metalness: 0.02 }},")
        lines.append("  });")
    else:
        return f"  // skip unknown type {typ!r} id={oid!r}\n"

    if abs(yaw) > 1e-6:
        lines.append(f"  try {{ n{idx}.angles = [0, {_fmt(yaw)}, 0]; }} catch (_) {{}}")
    lines.append(f"  nodes[{oid!r}] = n{idx};")
    return "\n".join(lines)


def generate(scene: dict[str, Any], case_name: str) -> str:
    objects = [o for o in (scene.get("objects") or []) if isinstance(o, dict)]
    body = "\n\n".join(emit_object(o, i) for i, o in enumerate(objects)) or "  // empty scene"

    # Rough ortho framing from AABB of positions
    xs, ys, zs = [], [], []
    for o in objects:
        p = _pos(o)
        xs.append(p[0])
        ys.append(p[1])
        zs.append(p[2])
        if o.get("type") == "box":
            xs.extend([p[0] - _num(o.get("w"), 1) / 2, p[0] + _num(o.get("w"), 1) / 2])
            ys.extend([p[1] - _num(o.get("h"), 1) / 2, p[1] + _num(o.get("h"), 1) / 2])
            zs.extend([p[2] - _num(o.get("d"), 1) / 2, p[2] + _num(o.get("d"), 1) / 2])
    if not xs:
        xs = ys = zs = [0.0]
    cx = (min(xs) + max(xs)) / 2
    cy = (min(ys) + max(ys)) / 2
    cz = (min(zs) + max(zs)) / 2
    span = max(max(xs) - min(xs), max(zs) - min(zs), max(ys) - min(ys), 20.0)
    ortho = max(span * 1.35, 40.0)
    # Default blockout camera: elev 32 azim 45
    elev = math.radians(32)
    azim = math.radians(45)
    eye_y = cy + ortho * math.sin(elev)
    eye_x = cx + ortho * math.cos(elev) * math.sin(azim)
    eye_z = cz + ortho * math.cos(elev) * math.cos(azim)

    return f'''/**
 * img2thingjs factory — {case_name}
 * Generated from ThingJS mass editor handoff.
 * Massing frozen (human editor). Continue: structural-pass → form-refinement → material-pass.
 * massingAuthority: editor-handoff
 */
const SCULPT_PASS = 'blockout';
const PASS_ORDER = [
  'blockout',
  'structural-pass',
  'form-refinement',
  'material-pass',
  'surface-pass',
  'lighting-pass',
  'interaction-pass',
  'optimization-pass',
];

function passAtLeast(current, need) {{
  const a = PASS_ORDER.indexOf(current);
  const b = PASS_ORDER.indexOf(need);
  if (a < 0 || b < 0) return false;
  return a >= b;
}}

const REF_CAM = {{
  projection: 'Orthographic',
  elevDeg: 32,
  azimDeg: 45,
  side: 1,
  target: [{_fmt(cx)}, {_fmt(cy)}, {_fmt(cz)}],
  orthoDistance: {_fmt(ortho)},
  eyeDist: {_fmt(ortho)},
  massingAuthority: 'editor-handoff',
}};

export function frameThingModelCamera(app, root) {{
  const cam = app?.camera;
  if (!cam) return;
  const position = [{_fmt(eye_x)}, {_fmt(eye_y)}, {_fmt(eye_z)}];
  const target = REF_CAM.target.slice();
  try {{ cam.setProjectionType?.('Orthographic'); }} catch (_) {{}}
  try {{
    if (typeof cam.flyTo === 'function') {{
      cam.flyTo({{ position, target, time: 0, duration: 0 }});
    }} else {{
      cam.position = position;
      cam.target = target;
    }}
  }} catch (_) {{}}
  try {{ cam.orthoDistance = REF_CAM.orthoDistance; }} catch (_) {{}}
  try {{ cam.setProjectionType?.('Orthographic'); }} catch (_) {{}}
  app.userData = app.userData || {{}};
  app.userData.refCamera = {{ ...REF_CAM }};
}}

export function createThingModel(app, options = {{}}) {{
  const parent = options.parent;
  if (!parent) throw new Error('createThingModel requires options.parent');
  const passId = options.passId || SCULPT_PASS;

  const root = new THING.Object3D({{ parent, name: {case_name!r} }});
  const nodes = {{}};

  // --- Step A massing (frozen from editor) ---
{body}

  // --- Later passes: agent fills structural / form / material ---
  if (passAtLeast(passId, 'structural-pass')) {{
    // TODO structural cues (agent)
  }}
  if (passAtLeast(passId, 'form-refinement')) {{
    // TODO form relief / facades (agent)
  }}
  if (passAtLeast(passId, 'material-pass')) {{
    // TODO materials / maps (agent) — do not edit EXT / mass sizes
  }}

  root.userData = root.userData || {{}};
  root.userData.sculptRuntime = {{
    passId,
    nodes,
    REF_CAM,
    massingAuthority: 'editor-handoff',
    massingFrozen: true,
  }};
  return root;
}}
'''


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--scene", required=True, type=Path)
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--case-name", default="editor-massing")
    args = ap.parse_args()

    scene = json.loads(args.scene.read_text(encoding="utf-8"))
    code = generate(scene, args.case_name)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(code, encoding="utf-8")
    print(f"wrote {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Measure white-massing GLB AABB as proportion priors for img2thingjs.

Does NOT write proportionContract. Agent uses reference.png for contracts and
this JSON as EXT starting hints.

Usage:
  python forge/stage1_intake/measure_glb_massing.py --glb workspace/<case>/massing.glb \\
    --out workspace/<case>/reviews/glb-massing-measure.json
"""

from __future__ import annotations

import argparse
import json
import math
import struct
import sys
from pathlib import Path
from typing import Any

SCHEMA = "img2thingjs.glb-massing-measure.v1"


def _read_glb_chunks(path: Path) -> tuple[dict[str, Any], bytes]:
    data = path.read_bytes()
    if len(data) < 12:
        raise ValueError("file too small for GLB")
    magic, version, length = struct.unpack_from("<III", data, 0)
    if magic != 0x46546C67:  # glTF
        raise ValueError(f"not a GLB (magic={magic:#x})")
    if version != 2:
        raise ValueError(f"unsupported GLB version {version}")
    if length > len(data):
        raise ValueError("GLB length exceeds file size")

    offset = 12
    json_chunk: dict[str, Any] | None = None
    bin_chunk = b""
    while offset + 8 <= len(data):
        chunk_len, chunk_type = struct.unpack_from("<II", data, offset)
        offset += 8
        chunk = data[offset : offset + chunk_len]
        offset += chunk_len
        if chunk_type == 0x4E4F534A:  # JSON
            json_chunk = json.loads(chunk.decode("utf-8"))
        elif chunk_type == 0x004E4942:  # BIN
            bin_chunk = chunk
    if json_chunk is None:
        raise ValueError("GLB missing JSON chunk")
    return json_chunk, bin_chunk


def _accessor_vec3_f32(
    gltf: dict[str, Any],
    bin_chunk: bytes,
    accessor_index: int,
) -> list[tuple[float, float, float]]:
    accessors = gltf.get("accessors") or []
    buffer_views = gltf.get("bufferViews") or []
    if accessor_index < 0 or accessor_index >= len(accessors):
        return []
    acc = accessors[accessor_index]
    if acc.get("type") != "VEC3" or int(acc.get("componentType") or 0) != 5126:
        return []
    count = int(acc.get("count") or 0)
    if count <= 0:
        return []
    bv_index = acc.get("bufferView")
    if bv_index is None:
        return []
    bv = buffer_views[int(bv_index)]
    bv_offset = int(bv.get("byteOffset") or 0)
    acc_offset = int(acc.get("byteOffset") or 0)
    stride = int(bv.get("byteStride") or 12)
    start = bv_offset + acc_offset
    out: list[tuple[float, float, float]] = []
    for i in range(count):
        o = start + i * stride
        if o + 12 > len(bin_chunk):
            break
        x, y, z = struct.unpack_from("<fff", bin_chunk, o)
        out.append((x, y, z))
    return out


def _mat4_identity() -> list[float]:
    return [
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1,
    ]


def _mat4_mul(a: list[float], b: list[float]) -> list[float]:
    out = [0.0] * 16
    for c in range(4):
        for r in range(4):
            out[c * 4 + r] = (
                a[0 * 4 + r] * b[c * 4 + 0]
                + a[1 * 4 + r] * b[c * 4 + 1]
                + a[2 * 4 + r] * b[c * 4 + 2]
                + a[3 * 4 + r] * b[c * 4 + 3]
            )
    return out


def _mat4_from_node(node: dict[str, Any]) -> list[float]:
    if "matrix" in node and isinstance(node["matrix"], list) and len(node["matrix"]) == 16:
        return [float(x) for x in node["matrix"]]
    t = node.get("translation") or [0, 0, 0]
    s = node.get("scale") or [1, 1, 1]
    r = node.get("rotation") or [0, 0, 0, 1]  # xyzw
    tx, ty, tz = float(t[0]), float(t[1]), float(t[2])
    sx, sy, sz = float(s[0]), float(s[1]), float(s[2])
    qx, qy, qz, qw = float(r[0]), float(r[1]), float(r[2]), float(r[3])
    # rotation matrix from quaternion
    xx, yy, zz = qx * qx, qy * qy, qz * qz
    xy, xz, yz = qx * qy, qx * qz, qy * qz
    wx, wy, wz = qw * qx, qw * qy, qw * qz
    rot = [
        1 - 2 * (yy + zz), 2 * (xy + wz), 2 * (xz - wy), 0,
        2 * (xy - wz), 1 - 2 * (xx + zz), 2 * (yz + wx), 0,
        2 * (xz + wy), 2 * (yz - wx), 1 - 2 * (xx + yy), 0,
        0, 0, 0, 1,
    ]
    scale = [
        sx, 0, 0, 0,
        0, sy, 0, 0,
        0, 0, sz, 0,
        0, 0, 0, 1,
    ]
    trans = [
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        tx, ty, tz, 1,
    ]
    return _mat4_mul(trans, _mat4_mul(rot, scale))


def _transform_point(m: list[float], p: tuple[float, float, float]) -> tuple[float, float, float]:
    x, y, z = p
    return (
        m[0] * x + m[4] * y + m[8] * z + m[12],
        m[1] * x + m[5] * y + m[9] * z + m[13],
        m[2] * x + m[6] * y + m[10] * z + m[14],
    )


def collect_world_positions(gltf: dict[str, Any], bin_chunk: bytes) -> list[tuple[float, float, float]]:
    nodes = gltf.get("nodes") or []
    meshes = gltf.get("meshes") or []
    scenes = gltf.get("scenes") or []
    scene_index = int(gltf.get("scene") or 0)
    roots = []
    if scenes and 0 <= scene_index < len(scenes):
        roots = list(scenes[scene_index].get("nodes") or [])
    if not roots:
        roots = list(range(len(nodes)))

    # parent map for walking
    children_of: dict[int, list[int]] = {i: [] for i in range(len(nodes))}
    has_parent = set()
    for i, node in enumerate(nodes):
        for c in node.get("children") or []:
            ci = int(c)
            children_of[i].append(ci)
            has_parent.add(ci)

    world: dict[int, list[float]] = {}

    def visit(idx: int, parent_m: list[float]) -> None:
        if idx < 0 or idx >= len(nodes):
            return
        local = _mat4_from_node(nodes[idx])
        m = _mat4_mul(parent_m, local)
        world[idx] = m
        for c in children_of.get(idx, []):
            visit(c, m)

    for r in roots:
        visit(int(r), _mat4_identity())

    points: list[tuple[float, float, float]] = []
    for idx, node in enumerate(nodes):
        mesh_i = node.get("mesh")
        if mesh_i is None:
            continue
        mesh_i = int(mesh_i)
        if mesh_i < 0 or mesh_i >= len(meshes):
            continue
        m = world.get(idx, _mat4_identity())
        for prim in meshes[mesh_i].get("primitives") or []:
            attrs = prim.get("attributes") or {}
            if "POSITION" not in attrs:
                continue
            for p in _accessor_vec3_f32(gltf, bin_chunk, int(attrs["POSITION"])):
                points.append(_transform_point(m, p))
    return points


def aabb_of(points: list[tuple[float, float, float]]) -> dict[str, Any]:
    if not points:
        raise ValueError("no POSITION vertices found in GLB")
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    zs = [p[2] for p in points]
    min_v = [min(xs), min(ys), min(zs)]
    max_v = [max(xs), max(ys), max(zs)]
    size = [max_v[i] - min_v[i] for i in range(3)]
    center = [(min_v[i] + max_v[i]) * 0.5 for i in range(3)]
    return {
        "min": min_v,
        "max": max_v,
        "size": size,  # [W, H, D] if Y-up
        "center": center,
        "axisHint": "size = [X width, Y height, Z depth] assuming Y-up",
    }


def measure_glb(path: Path) -> dict[str, Any]:
    gltf, bin_chunk = _read_glb_chunks(path)
    points = collect_world_positions(gltf, bin_chunk)
    box = aabb_of(points)
    size = box["size"]
    # Suggested EXT prior: map GLB AABB to a single main envelope (agent splits L later)
    hints = {
        "mainW": round(float(size[0]), 4),
        "mainH": round(float(size[1]), 4),
        "mainD": round(float(size[2]), 4),
        "towerCx": round(float(box["center"][0]), 4),
        "towerCz": round(float(box["center"][2]), 4),
        "note": (
            "GLB AABB prior only — write proportionContract from reference.png; "
            "use these as EXT starting hints; split annex from clay silhouette on the ref"
        ),
    }
    meshes = gltf.get("meshes") or []
    nodes = gltf.get("nodes") or []
    return {
        "schema": SCHEMA,
        "source": str(path).replace("\\", "/"),
        "bytes": path.stat().st_size,
        "meshCount": len(meshes),
        "nodeCount": len(nodes),
        "vertexSampleCount": len(points),
        "aabb": box,
        "extHints": hints,
        "authority": "reference.png wins on conflict; GLB is massing prior only",
    }


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--glb", type=Path, default=None, help="path to massing.glb")
    p.add_argument(
        "--out",
        type=Path,
        default=None,
        help="output JSON (default: <case>/reviews/glb-massing-measure.json)",
    )
    p.add_argument("--workspace", type=Path, default=None, help="case dir (implies --glb massing.glb)")
    p.add_argument("--json", action="store_true")
    args = p.parse_args(argv)

    glb: Path | None = args.glb
    if glb is None and args.workspace:
        glb = args.workspace.expanduser().resolve() / "massing.glb"
    if glb is None:
        p.error("need --glb or --workspace")
    glb = glb.expanduser().resolve()
    if not glb.is_file():
        print(f"ERROR: GLB not found: {glb}", file=sys.stderr)
        return 1

    out = args.out
    if out is None and args.workspace:
        out = args.workspace.expanduser().resolve() / "reviews" / "glb-massing-measure.json"
    if out is None:
        if glb.name == "massing.glb":
            out = glb.parent / "reviews" / "glb-massing-measure.json"
        else:
            out = glb.with_suffix(".measure.json")

    try:
        result = measure_glb(glb)
    except Exception as exc:  # noqa: BLE001
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    out = out.expanduser().resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    if args.json:
        print(json.dumps({"ok": True, "out": str(out), **result}, ensure_ascii=False, indent=2))
    else:
        size = result["aabb"]["size"]
        print(f"wrote {out}")
        print(f"  AABB size W={size[0]:.3f} H={size[1]:.3f} D={size[2]:.3f}")
        print(
            f"  extHints mainW/H/D="
            f"{result['extHints']['mainW']}/{result['extHints']['mainH']}/{result['extHints']['mainD']}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

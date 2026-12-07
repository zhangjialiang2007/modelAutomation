#!/usr/bin/env python3
"""Compute per-mesh world AABB from GLB with node transforms applied."""

from __future__ import annotations

import json
import struct
import sys
from pathlib import Path


def main() -> int:
    glb_path = Path("workspace/charcoal-glass-l-tower-wing-20260831/massing.glb")
    data = glb_path.read_bytes()

    magic, version, length = struct.unpack_from("<III", data, 0)
    offset = 12
    json_chunk = None
    bin_chunk = b""

    while offset + 8 <= len(data):
        chunk_len, chunk_type = struct.unpack_from("<II", data, offset)
        offset += 8
        chunk = data[offset : offset + chunk_len]
        offset += chunk_len
        if chunk_type == 0x4E4F534A:
            json_chunk = json.loads(chunk.decode("utf-8"))
        elif chunk_type == 0x004E4942:
            bin_chunk = chunk

    gltf = json_chunk
    nodes = gltf.get("nodes") or []
    meshes = gltf.get("meshes") or []

    # Build parent/children map
    children_of: dict[int, list[int]] = {i: [] for i in range(len(nodes))}
    for i, node in enumerate(nodes):
        for c in node.get("children") or []:
            children_of[i].append(int(c))

    # Compute world matrices
    def mat4_from_node(node):
        t = node.get("translation") or [0, 0, 0]
        s = node.get("scale") or [1, 1, 1]
        tx, ty, tz = float(t[0]), float(t[1]), float(t[2])
        sx, sy, sz = float(s[0]), float(s[1]), float(s[2])
        # No rotation in this GLB, use scale + translate
        return [
            sx, 0, 0, 0,
            0, sy, 0, 0,
            0, 0, sz, 0,
            tx, ty, tz, 1,
        ]

    def transform_point(m, p):
        x, y, z = p
        return (
            m[0]*x + m[4]*y + m[8]*z + m[12],
            m[1]*x + m[5]*y + m[9]*z + m[13],
            m[2]*x + m[6]*y + m[10]*z + m[14],
        )

    world_mats = {}
    def visit(idx, parent_m):
        local = mat4_from_node(nodes[idx])
        # parent_m * local (column-major)
        m = [0.0]*16
        for c in range(4):
            for r in range(4):
                m[c*4+r] = (parent_m[0*4+r]*local[c*4+0] +
                            parent_m[1*4+r]*local[c*4+1] +
                            parent_m[2*4+r]*local[c*4+2] +
                            parent_m[3*4+r]*local[c*4+3])
        world_mats[idx] = m
        for c in children_of.get(idx, []):
            visit(c, m)

    # Root nodes (no parent)
    roots = [i for i, n in enumerate(nodes) if not any(c == i for n2 in nodes for c in (n2.get("children") or []))]
    for r in roots:
        visit(r, [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1])

    # Per-mesh world AABB
    results = []
    for i, mesh in enumerate(meshes):
        prim = mesh["primitives"][0]
        pos_acc_idx = prim["attributes"]["POSITION"]
        accessors = gltf.get("accessors") or []
        acc = accessors[pos_acc_idx]
        bv = (gltf.get("bufferViews") or [])[acc["bufferView"]]

        start = int(bv.get("byteOffset") or 0) + int(acc.get("byteOffset") or 0)
        stride = int(bv.get("byteStride") or 12)
        count = int(acc.get("count") or 0)

        # Find node index
        node_idx = None
        for ni, n in enumerate(nodes):
            if n.get("mesh") == i:
                node_idx = ni
                break

        m = world_mats.get(node_idx, [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1])

        xs, ys, zs = [], [], []
        for j in range(count):
            o = start + j * stride
            lx, ly, lz = struct.unpack_from("<fff", bin_chunk, o)
            wx, wy, wz = transform_point(m, (lx, ly, lz))
            xs.append(wx); ys.append(wy); zs.append(wz)

        min_v = [min(xs), min(ys), min(zs)]
        max_v = [max(xs), max(ys), max(zs)]
        size = [max_v[k] - min_v[k] for k in range(3)]
        center = [(min_v[k] + max_v[k]) * 0.5 for k in range(3)]

        name = nodes[node_idx].get("name", f"mesh{i}") if node_idx is not None else f"mesh{i}"

        result = {
            "meshIndex": i,
            "nodeIndex": node_idx,
            "name": name,
            "worldMin": [round(v, 6) for v in min_v],
            "worldMax": [round(v, 6) for v in max_v],
            "worldSize": [round(v, 6) for v in size],
            "worldCenter": [round(v, 6) for v in center],
        }
        results.append(result)
        print(f"\n{name} (mesh {i}, node {node_idx}):")
        print(f"  World min: {min_v}")
        print(f"  World max: {max_v}")
        print(f"  World size (W,H,D): {[round(v,4) for v in size]}")
        print(f"  World center: {[round(v,4) for v in center]}")

    # Save JSON
    out_path = Path("workspace/charcoal-glass-l-tower-wing-20260831/reviews/glb-per-mesh-aabb.json")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(results, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"\nSaved to {out_path}")

    # Print proportion analysis
    print("\n=== Proportion Analysis ===")
    tower = results[1]  # 塔楼
    wing = results[2]   # 翼楼
    tw, th, td = tower["worldSize"]
    ww, wh, wd = wing["worldSize"]
    print(f"Tower: {tw:.3f} x {th:.3f} x {td:.3f}")
    print(f"Wing:  {ww:.3f} x {wh:.3f} x {wd:.3f}")
    print(f"H ratio (wing/tower): {wh/th:.3f}")
    print(f"W ratio (wing/tower): {ww/tw:.3f}")
    print(f"D ratio (wing/tower): {wd/td:.3f}")

    return 0

if __name__ == "__main__":
    raise SystemExit(main())

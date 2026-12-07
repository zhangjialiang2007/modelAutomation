#!/usr/bin/env python3
"""Parse per-mesh world AABB from GLB for detailed massing analysis."""

from __future__ import annotations

import json
import struct
import sys
from pathlib import Path


def main() -> int:
    glb_path = Path("workspace/grey-louver-tower-glass-pavilion-20260903/massing.glb")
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

    print(f"Nodes: {len(nodes)}, Meshes: {len(meshes)}")

    # Build world matrices
    def mat4_identity():
        return [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]

    def mat4_mul(a, b):
        out = [0.0]*16
        for c in range(4):
            for r in range(4):
                out[c*4+r] = (
                    a[0*4+r]*b[c*4+0] + a[1*4+r]*b[c*4+1] +
                    a[2*4+r]*b[c*4+2] + a[3*4+r]*b[c*4+3]
                )
        return out

    def mat4_from_node(node):
        if "matrix" in node:
            return [float(x) for x in node["matrix"]]
        t = node.get("translation") or [0,0,0]
        s = node.get("scale") or [1,1,1]
        r = node.get("rotation") or [0,0,0,1]
        tx,ty,tz = float(t[0]),float(t[1]),float(t[2])
        sx,sy,sz = float(s[0]),float(s[1]),float(s[2])
        qx,qy,qz,qw = float(r[0]),float(r[1]),float(r[2]),float(r[3])
        xx,yy,zz = qx*qx, qy*qy, qz*qz
        xy,xz,yz = qx*qy, qx*qz, qy*qz
        wx,wy,wz = qw*qx, qw*qy, qw*qz
        rot = [
            1-2*(yy+zz), 2*(xy+wz), 2*(xz-wy), 0,
            2*(xy-wz), 1-2*(xx+zz), 2*(yz+wx), 0,
            2*(xz+wy), 2*(yz-wx), 1-2*(xx+yy), 0,
            0, 0, 0, 1,
        ]
        scale = [sx,0,0,0, 0,sy,0,0, 0,0,sz,0, 0,0,0,1]
        trans = [1,0,0,0, 0,1,0,0, 0,0,1,0, tx,ty,tz,1]
        return mat4_mul(trans, mat4_mul(rot, scale))

    # Build children map
    children_of = {i: [] for i in range(len(nodes))}
    for i, node in enumerate(nodes):
        for c in node.get("children") or []:
            children_of[i].append(int(c))

    scenes = gltf.get("scenes") or []
    scene_index = int(gltf.get("scene") or 0)
    roots = list(scenes[scene_index].get("nodes") or []) if scenes else list(range(len(nodes)))

    world = {}
    def visit(idx, parent_m):
        if idx < 0 or idx >= len(nodes): return
        local = mat4_from_node(nodes[idx])
        m = mat4_mul(parent_m, local)
        world[idx] = m
        for c in children_of.get(idx, []):
            visit(c, m)

    for r in roots:
        visit(int(r), mat4_identity())

    def transform_point(m, p):
        x,y,z = p
        return (
            m[0]*x + m[4]*y + m[8]*z + m[12],
            m[1]*x + m[5]*y + m[9]*z + m[13],
            m[2]*x + m[6]*y + m[10]*z + m[14],
        )

    accessors = gltf.get("accessors") or []
    buffer_views = gltf.get("bufferViews") or []

    # Parse per-mesh world AABB
    for i, mesh in enumerate(meshes):
        prim = mesh["primitives"][0]
        pos_accessor_idx = prim["attributes"]["POSITION"]
        acc = accessors[pos_accessor_idx]
        bv_index = acc["bufferView"]
        bv = buffer_views[bv_index]

        bv_offset = int(bv.get("byteOffset") or 0)
        acc_offset = int(acc.get("byteOffset") or 0)
        stride = int(bv.get("byteStride") or 12)
        start = bv_offset + acc_offset
        count = int(acc.get("count") or 0)

        # Find node(s) using this mesh
        node_indices = [ni for ni, node in enumerate(nodes) if node.get("mesh") == i]

        for node_idx in node_indices:
            m = world.get(node_idx, mat4_identity())
            xs, ys, zs = [], [], []
            for j in range(count):
                o = start + j * stride
                if o + 12 > len(bin_chunk): break
                x, y, z = struct.unpack_from("<fff", bin_chunk, o)
                wx, wy, wz = transform_point(m, (x, y, z))
                xs.append(wx); ys.append(wy); zs.append(wz)

            if not xs: continue
            min_v = [min(xs), min(ys), min(zs)]
            max_v = [max(xs), max(ys), max(zs)]
            size = [max_v[k] - min_v[k] for k in range(3)]
            center = [(min_v[k] + max_v[k]) * 0.5 for k in range(3)]

            node = nodes[node_idx]
            print(f"\nMesh {i} (node {node_idx}):")
            print(f"  Node name: {node.get('name', '(none)')}")
            print(f"  Vertices: {len(xs)}")
            print(f"  World Min: {[round(v,4) for v in min_v]}")
            print(f"  World Max: {[round(v,4) for v in max_v]}")
            print(f"  World Size (W,H,D): {[round(v,4) for v in size]}")
            print(f"  World Center: {[round(v,4) for v in center]}")

    return 0

if __name__ == "__main__":
    raise SystemExit(main())

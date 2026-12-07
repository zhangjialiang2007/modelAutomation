#!/usr/bin/env python3
"""Parse per-mesh AABB from GLB for detailed massing analysis."""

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
    
    print(f"Nodes: {len(nodes)}, Meshes: {len(meshes)}")
    
    # Parse per-mesh AABB
    for i, mesh in enumerate(meshes):
        prim = mesh["primitives"][0]
        pos_accessor_idx = prim["attributes"]["POSITION"]
        accessors = gltf.get("accessors") or []
        acc = accessors[pos_accessor_idx]
        bv_index = acc["bufferView"]
        buffer_views = gltf.get("bufferViews") or []
        bv = buffer_views[bv_index]
        
        bv_offset = int(bv.get("byteOffset") or 0)
        acc_offset = int(acc.get("byteOffset") or 0)
        stride = int(bv.get("byteStride") or 12)
        start = bv_offset + acc_offset
        count = int(acc.get("count") or 0)
        
        xs, ys, zs = [], [], []
        for j in range(count):
            o = start + j * stride
            x, y, z = struct.unpack_from("<fff", bin_chunk, o)
            xs.append(x); ys.append(y); zs.append(z)
        
        min_v = [min(xs), min(ys), min(zs)]
        max_v = [max(xs), max(ys), max(zs)]
        size = [max_v[k] - min_v[k] for k in range(3)]
        center = [(min_v[k] + max_v[k]) * 0.5 for k in range(3)]
        
        # Find which node uses this mesh
        node_idx = None
        for ni, node in enumerate(nodes):
            if node.get("mesh") == i:
                node_idx = ni
                break
        
        print(f"\nMesh {i} (node {node_idx}):")
        print(f"  Vertices: {count}")
        print(f"  Min: {min_v}")
        print(f"  Max: {max_v}")
        print(f"  Size (W,H,D): {size}")
        print(f"  Center: {center}")
        
        if node_idx is not None:
            node = nodes[node_idx]
            print(f"  Node name: {node.get('name', '(none)')}")
            if 'translation' in node:
                print(f"  Node translation: {node['translation']}")
            if 'scale' in node:
                print(f"  Node scale: {node['scale']}")

    return 0

if __name__ == "__main__":
    raise SystemExit(main())

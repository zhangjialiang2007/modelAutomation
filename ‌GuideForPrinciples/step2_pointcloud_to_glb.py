"""阶段 2：点云 -> 三角网格 -> 静态 GLB。

参考 PointCloundDemo 的链路：解析 PLY/PCD/XYZ -> 法向估计 -> 泊松重建 ->
Marching Tetrahedra -> 网格清洗/简化。示例针对高度场面部点云，采用更直观的
「投影栅格化 + 邻格三角化」得到三角面，输出不含骨骼的静态 GLB。
"""
import math
import os

from glb_utils import ARRAY_BUFFER, ELEMENT_ARRAY_BUFFER, BufferBuilder, write_glb

BASE_DIR = os.path.dirname(__file__)
INPUT_FILE = os.path.join(BASE_DIR, 'output', 'face_pointcloud.ply')
OUTPUT_FILE = os.path.join(BASE_DIR, 'output', 'face_static.glb')
RESOLUTION = 61


def load_ply(path):
    """读取 ASCII PLY 的 x/y/z/nx/ny/nz 六个属性。"""
    with open(path, 'r', encoding='ascii') as fp:
        lines = fp.read().splitlines()
    header_end = lines.index('end_header')
    names = [line.split()[-1] for line in lines[:header_end] if line.startswith('property float')]
    index = {name: i for i, name in enumerate(names)}
    points = []
    for line in lines[header_end + 1:]:
        if not line.strip():
            continue
        parts = line.split()
        points.append(tuple(float(parts[index[k]]) for k in ('x', 'y', 'z', 'nx', 'ny', 'nz')))
    return points


def reconstruct_heightfield(points, resolution):
    """把散乱点投影到 XY 栅格，逐格取平均，再连接相邻格生成三角面。"""
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    xmin, xmax, ymin, ymax = min(xs), max(xs), min(ys), max(ys)
    cells = {}
    for x, y, z, nx, ny, nz in points:
        i = round((x - xmin) / (xmax - xmin) * (resolution - 1))
        j = round((y - ymin) / (ymax - ymin) * (resolution - 1))
        cells.setdefault((i, j), []).append((z, nx, ny, nz))

    positions, normals = [], []
    for j in range(resolution):
        for i in range(resolution):
            values = cells.get((i, j))
            if not values:
                # 少量空洞用最近邻补齐，保证三角网连续
                for radius in range(1, resolution):
                    neighbors = [cells[(a, b)] for a, b in cells
                                 if max(abs(a - i), abs(b - j)) == radius]
                    if neighbors:
                        values = neighbors[0]
                        break
            if values:
                z = sum(v[0] for v in values) / len(values)
                n = [sum(v[k] for v in values) / len(values) for k in (1, 2, 3)]
                length = math.sqrt(sum(c * c for c in n)) or 1.0
                n = [c / length for c in n]
            else:
                z, n = 0.0, (0.0, 0.0, 1.0)
            positions.extend((xmin + (xmax - xmin) * i / (resolution - 1),
                              ymin + (ymax - ymin) * j / (resolution - 1), z))
            normals.extend(n)

    indices = []
    for j in range(resolution - 1):
        for i in range(resolution - 1):
            v00 = j * resolution + i
            v10 = v00 + 1
            v01 = v00 + resolution
            v11 = v01 + 1
            indices.extend((v00, v10, v01))  # 逆时针，正面朝 +Z
            indices.extend((v10, v11, v01))
    return positions, normals, indices


def main():
    points = load_ply(INPUT_FILE)
    positions, normals, indices = reconstruct_heightfield(points, RESOLUTION)

    builder = BufferBuilder()
    pos_acc = builder.add_accessor(builder.pack_floats(positions), 5126, 'VEC3',
                                   len(positions) // 3, target=ARRAY_BUFFER, with_bounds=True)
    nor_acc = builder.add_accessor(builder.pack_floats(normals), 5126, 'VEC3',
                                   len(normals) // 3, target=ARRAY_BUFFER)
    idx_acc = builder.add_accessor(builder.pack_uint16(indices), 5123, 'SCALAR',
                                   len(indices), target=ELEMENT_ARRAY_BUFFER)

    gltf = {
        'asset': {'version': '2.0', 'generator': 'GuideForPrinciples/step2'},
        'scene': 0,
        'scenes': [{'nodes': [0]}],
        'nodes': [{'name': 'FaceStatic', 'mesh': 0}],
        'meshes': [{'name': 'FaceMesh', 'primitives': [{
            'attributes': {'POSITION': pos_acc, 'NORMAL': nor_acc},
            'indices': idx_acc,
            'material': 0,
        }]}],
        'materials': [{'name': 'Skin', 'doubleSided': True, 'pbrMetallicRoughness': {
            'baseColorFactor': [0.85, 0.68, 0.58, 1.0],
            'metallicFactor': 0.0,
            'roughnessFactor': 0.85,
        }}],
        'buffers': [{'byteLength': len(builder.binary)}],
        'bufferViews': builder.buffer_views,
        'accessors': builder.accessors,
    }
    write_glb(OUTPUT_FILE, gltf, builder.binary)
    print('[2/3] 已生成静态三角网格 GLB：{}（{} 顶点 / {} 三角面）'.format(
        os.path.basename(OUTPUT_FILE), len(positions) // 3, len(indices) // 3))


if __name__ == '__main__':
    main()

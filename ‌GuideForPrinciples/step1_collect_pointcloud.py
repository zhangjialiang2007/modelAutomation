"""阶段 1：面部点云数据采集（示例用参数化曲面模拟扫描，输出 PLY）。

真实项目通常用结构光 / TOF 深度相机或多目重建得到散乱点云；
这里生成带轻微噪声的规则采样点云，便于后续步骤复现。
"""
import math
import os
import random

RESOLUTION = 61      # 61 x 61 = 3721 个点
JITTER = 0.0035      # 模拟扫描噪声
OUTPUT_DIR = os.path.join(os.path.dirname(__file__), 'output')
OUTPUT_FILE = os.path.join(OUTPUT_DIR, 'face_pointcloud.ply')


def face_height(x, y):
    """参数化面部高度场 z=f(x,y)：轮廓 + 鼻梁 + 颧骨 + 眼窝 + 嘴部。"""
    z = 0.55 * math.sqrt(max(0.0, 1.0 - (x / 1.05) ** 2 - (y / 1.25) ** 2))
    z += 0.32 * math.exp(-((x / 0.13) ** 2 + ((y - 0.05) / 0.24) ** 2))
    for side in (-1, 1):
        z += 0.08 * math.exp(-(((x - side * 0.45) / 0.28) ** 2 + ((y + 0.10) / 0.30) ** 2))
        z -= 0.12 * math.exp(-(((x - side * 0.32) / 0.17) ** 2 + ((y - 0.28) / 0.14) ** 2))
    z -= 0.05 * math.exp(-((x / 0.22) ** 2 + ((y + 0.48) / 0.10) ** 2))
    return z


def face_normal(x, y):
    """高度场法向：n = normalize(-df/dx, -df/dy, 1)。"""
    eps = 1e-3
    dx = (face_height(x + eps, y) - face_height(x - eps, y)) / (2 * eps)
    dy = (face_height(x, y + eps) - face_height(x, y - eps)) / (2 * eps)
    nx, ny, nz = -dx, -dy, 1.0
    length = math.sqrt(nx * nx + ny * ny + nz * nz)
    return nx / length, ny / length, nz / length


def main():
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    random.seed(20261209)
    points = []
    for j in range(RESOLUTION):
        y = -1.0 + 2.0 * j / (RESOLUTION - 1)
        for i in range(RESOLUTION):
            x = -1.0 + 2.0 * i / (RESOLUTION - 1)
            px = x + random.uniform(-JITTER, JITTER)
            py = y + random.uniform(-JITTER, JITTER)
            nx, ny, nz = face_normal(px, py)
            points.append((px, py, face_height(px, py), nx, ny, nz))

    with open(OUTPUT_FILE, 'w', encoding='ascii') as fp:
        fp.write('ply\nformat ascii 1.0\ncomment synthetic face scan\n')
        fp.write('element vertex {}\n'.format(len(points)))
        for name in ('x', 'y', 'z', 'nx', 'ny', 'nz'):
            fp.write('property float {}\n'.format(name))
        fp.write('end_header\n')
        for p in points:
            fp.write(' '.join('{:.6f}'.format(v) for v in p) + '\n')
    print('[1/3] 已生成点云：{}（{} 个点）'.format(os.path.basename(OUTPUT_FILE), len(points)))


if __name__ == '__main__':
    main()

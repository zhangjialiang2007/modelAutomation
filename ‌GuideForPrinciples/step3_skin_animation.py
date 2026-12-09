"""阶段 3：在静态网格上创建节点、骨骼、蒙皮与动画，输出可播放的 GLB。

glTF 中骨骼就是普通 node；skin 用 JOINTS_0 / WEIGHTS_0 描述顶点受哪些骨骼影响，
inverseBindMatrices 把顶点从全局空间变换到骨骼局部空间；animation 由
sampler(input/output/interpolation) + channel(target node/path) 组成。
"""
import math
import os

from glb_utils import (ARRAY_BUFFER, ELEMENT_ARRAY_BUFFER, BufferBuilder,
                       read_accessor, read_glb, write_glb)

BASE_DIR = os.path.dirname(__file__)
INPUT_FILE = os.path.join(BASE_DIR, 'output', 'face_static.glb')
OUTPUT_FILE = os.path.join(BASE_DIR, 'output', 'face_animated.glb')

# 骨骼在绑定姿态下的位置（全局坐标）
JOINTS = {
    'head': (0.0, 0.0, 0.0),
    'jaw': (0.0, -0.42, 0.12),
    'eye_l': (0.32, 0.28, 0.10),
    'eye_r': (-0.32, 0.28, 0.10),
}


def clamp(value, low=0.0, high=1.0):
    return max(low, min(high, value))


def skin_weights(x, y):
    """按面部区域分配 4 根骨骼的权重（真实项目可用热扩散 / 自动权重）。"""
    jaw = clamp((-0.28 - y) / 0.40) * 0.85
    eye_l = 0.70 * math.exp(-(((x - 0.32) / 0.18) ** 2 + ((y - 0.28) / 0.16) ** 2))
    eye_r = 0.70 * math.exp(-(((x + 0.32) / 0.18) ** 2 + ((y - 0.28) / 0.16) ** 2))
    head = max(0.0, 1.0 - jaw - eye_l - eye_r)
    total = head + jaw + eye_l + eye_r
    return [head / total, jaw / total, eye_l / total, eye_r / total]


def mat4_translation(t):
    """列主序 4x4 平移矩阵；glTF 平移分量位于索引 12/13/14。"""
    return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, t[0], t[1], t[2], 1]


def inverse_bind_matrix(node_translation):
    """绑定姿态下全局矩阵的逆；本示例骨骼只有平移，逆矩阵即平移取负。"""
    t = node_translation
    return mat4_translation((-t[0], -t[1], -t[2]))


def quat_axis_angle(axis, degrees):
    """绕任意轴旋转的四元数 (x, y, z, w)。"""
    half = math.radians(degrees) / 2.0
    s = math.sin(half)
    return [axis[0] * s, axis[1] * s, axis[2] * s, math.cos(half)]


def build_animation(builder):
    """创建时间轴与各骨骼关键帧，返回 (samplers, channels)。"""
    times = [0.0, 0.5, 1.0, 1.5, 2.0]
    time_acc = builder.add_accessor(builder.pack_floats(times), 5126, 'SCALAR', len(times),
                                    with_bounds=True)

    def vec4_track(keys):
        data = [c for frame in keys for c in frame]
        return builder.add_accessor(builder.pack_floats(data), 5126, 'VEC4', len(keys))

    def vec3_track(keys):
        data = [c for frame in keys for c in frame]
        return builder.add_accessor(builder.pack_floats(data), 5126, 'VEC3', len(keys))

    identity = [0.0, 0.0, 0.0, 1.0]
    jaw_rot = vec4_track([identity, quat_axis_angle((1, 0, 0), 18), identity,
                          quat_axis_angle((1, 0, 0), -8), identity])
    jaw_move = vec3_track([
        JOINTS['jaw'],
        (JOINTS['jaw'][0], JOINTS['jaw'][1] - 0.05, JOINTS['jaw'][2] - 0.02),
        JOINTS['jaw'],
        (JOINTS['jaw'][0], JOINTS['jaw'][1] - 0.02, JOINTS['jaw'][2]),
        JOINTS['jaw'],
    ])
    eye_l_rot = vec4_track([identity, quat_axis_angle((0, 1, 0), 15), identity,
                            quat_axis_angle((0, 1, 0), -15), identity])
    eye_r_rot = vec4_track([identity, quat_axis_angle((0, 1, 0), 15), identity,
                            quat_axis_angle((0, 1, 0), -15), identity])

    samplers, channels = [], []
    for name, output_acc, node, path in (
        ('jawRotation', jaw_rot, 2, 'rotation'),
        ('jawTranslation', jaw_move, 2, 'translation'),
        ('eyeLRotation', eye_l_rot, 3, 'rotation'),
        ('eyeRRotation', eye_r_rot, 4, 'rotation'),
    ):
        sampler_index = len(samplers)
        samplers.append({'name': name, 'input': time_acc, 'output': output_acc,
                         'interpolation': 'LINEAR'})
        channels.append({'sampler': sampler_index, 'target': {'node': node, 'path': path}})
    return samplers, channels


def main():
    static_gltf, blob = read_glb(INPUT_FILE)
    position = list(read_accessor(static_gltf, blob, 0))
    normal = list(read_accessor(static_gltf, blob, 1))
    indices = list(read_accessor(static_gltf, blob, 2))
    vertex_count = len(position) // 3

    builder = BufferBuilder()
    pos_acc = builder.add_accessor(builder.pack_floats(position), 5126, 'VEC3', vertex_count,
                                   target=ARRAY_BUFFER, with_bounds=True)
    nor_acc = builder.add_accessor(builder.pack_floats(normal), 5126, 'VEC3', vertex_count,
                                   target=ARRAY_BUFFER)
    # JOINTS_0 的值是 skin.joints 数组下标，不是 node 索引
    joints_acc = builder.add_accessor(builder.pack_uint16([0, 1, 2, 3] * vertex_count),
                                      5123, 'VEC4', vertex_count, target=ARRAY_BUFFER)
    weight_data = []
    for i in range(vertex_count):
        weight_data.extend(skin_weights(position[i * 3], position[i * 3 + 1]))
    weight_acc = builder.add_accessor(builder.pack_floats(weight_data), 5126, 'VEC4',
                                      vertex_count, target=ARRAY_BUFFER)
    idx_acc = builder.add_accessor(builder.pack_uint16(indices), 5123, 'SCALAR',
                                   len(indices), target=ELEMENT_ARRAY_BUFFER)

    # skin.joints 顺序必须与 JOINTS_0 索引一致：0=Head, 1=Jaw, 2=Eye.L, 3=Eye.R
    ibm_data = [v for key in ('head', 'jaw', 'eye_l', 'eye_r')
                for v in inverse_bind_matrix(JOINTS[key])]
    ibm_acc = builder.add_accessor(builder.pack_floats(ibm_data), 5126, 'MAT4', 4)

    samplers, channels = build_animation(builder)

    gltf = {
        'asset': {'version': '2.0', 'generator': 'GuideForPrinciples/step3'},
        'scene': 0,
        'scenes': [{'nodes': [0, 5]}],
        'nodes': [
            {'name': 'FaceRoot', 'children': [1]},
            {'name': 'HeadJoint', 'translation': list(JOINTS['head']), 'children': [2, 3, 4]},
            {'name': 'JawJoint', 'translation': list(JOINTS['jaw'])},
            {'name': 'Eye.L', 'translation': list(JOINTS['eye_l'])},
            {'name': 'Eye.R', 'translation': list(JOINTS['eye_r'])},
            {'name': 'FaceMesh', 'mesh': 0, 'skin': 0},
        ],
        'meshes': [{'name': 'FaceMesh', 'primitives': [{
            'attributes': {'POSITION': pos_acc, 'NORMAL': nor_acc,
                           'JOINTS_0': joints_acc, 'WEIGHTS_0': weight_acc},
            'indices': idx_acc,
            'material': 0,
        }]}],
        'materials': [{'name': 'Skin', 'doubleSided': True, 'pbrMetallicRoughness': {
            'baseColorFactor': [0.85, 0.68, 0.58, 1.0],
            'metallicFactor': 0.0,
            'roughnessFactor': 0.85,
        }}],
        'skins': [{'name': 'FaceSkin', 'joints': [1, 2, 3, 4], 'skeleton': 1,
                   'inverseBindMatrices': ibm_acc}],
        'animations': [{'name': 'FaceAnim', 'samplers': samplers, 'channels': channels}],
        'buffers': [{'byteLength': len(builder.binary)}],
        'bufferViews': builder.buffer_views,
        'accessors': builder.accessors,
    }
    write_glb(OUTPUT_FILE, gltf, builder.binary)

    # 自检：重新读取 GLB，确认骨骼 / 蒙皮 / 动画通道完整
    check, _ = read_glb(OUTPUT_FILE)
    assert len(check['nodes']) == 6
    assert check['skins'][0]['joints'] == [1, 2, 3, 4]
    assert len(check['animations'][0]['channels']) == 4
    assert 'JOINTS_0' in check['meshes'][0]['primitives'][0]['attributes']
    print('[3/3] 已生成带骨骼蒙皮动画的 GLB：{}'.format(os.path.basename(OUTPUT_FILE)))
    print('       节点 {} 个 / 骨骼 {} 根 / 动画通道 {} 条'.format(
        len(check['nodes']), len(check['skins'][0]['joints']),
        len(check['animations'][0]['channels'])))


if __name__ == '__main__':
    main()

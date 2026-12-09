"""glTF 2.0 / GLB 的最小读写工具，仅依赖 Python 标准库。"""
import json
import struct

COMPONENT_FORMAT = {5121: 'B', 5123: 'H', 5125: 'I', 5126: 'f'}
NUM_COMPONENTS = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}
ARRAY_BUFFER = 34962
ELEMENT_ARRAY_BUFFER = 34963


class BufferBuilder:
    """把多段二进制数据打包进一个 buffer，并记录 bufferView / accessor。"""

    def __init__(self):
        self.binary = bytearray()
        self.buffer_views = []
        self.accessors = []

    def _align4(self):
        padding = (-len(self.binary)) % 4
        if padding:
            self.binary.extend(b'\x00' * padding)

    def add_view(self, raw, target=None):
        self._align4()
        offset = len(self.binary)
        self.binary.extend(raw)
        view = {'buffer': 0, 'byteOffset': offset, 'byteLength': len(raw)}
        if target is not None:
            view['target'] = target
        self.buffer_views.append(view)
        return len(self.buffer_views) - 1

    def add_accessor(self, raw, component_type, data_type, count, target=None, with_bounds=False):
        view_index = self.add_view(raw, target)
        accessor = {
            'bufferView': view_index,
            'componentType': component_type,
            'count': count,
            'type': data_type,
        }
        if with_bounds:
            # POSITION 和动画时间轴必须给出 min/max
            values = struct.unpack('<' + COMPONENT_FORMAT[component_type] *
                                   (count * NUM_COMPONENTS[data_type]), raw)
            n = NUM_COMPONENTS[data_type]
            accessor['min'] = [min(values[i::n]) for i in range(n)]
            accessor['max'] = [max(values[i::n]) for i in range(n)]
        self.accessors.append(accessor)
        return len(self.accessors) - 1

    @staticmethod
    def pack_floats(values):
        return struct.pack('<' + 'f' * len(values), *values)

    @staticmethod
    def pack_uint16(values):
        return struct.pack('<' + 'H' * len(values), *values)


def write_glb(path, gltf, binary):
    """按 GLB 容器规范写入：12 字节头 + JSON chunk + BIN chunk。"""
    json_chunk = json.dumps(gltf, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    json_chunk += b' ' * ((-len(json_chunk)) % 4)          # JSON chunk 用空格补齐
    binary = bytes(binary) + b'\x00' * ((-len(binary)) % 4)  # BIN chunk 用 0 补齐
    total = 12 + 8 + len(json_chunk) + 8 + len(binary)
    with open(path, 'wb') as fp:
        fp.write(struct.pack('<4sII', b'glTF', 2, total))
        fp.write(struct.pack('<I4s', len(json_chunk), b'JSON'))
        fp.write(json_chunk)
        fp.write(struct.pack('<I4s', len(binary), b'BIN\x00'))
        fp.write(binary)


def read_glb(path):
    """读取 GLB，返回 (gltf 字典, BIN chunk 字节)。"""
    with open(path, 'rb') as fp:
        data = fp.read()
    magic, version, length = struct.unpack_from('<4sII', data, 0)
    if magic != b'glTF' or version != 2:
        raise ValueError('不是有效的 glTF 2.0 GLB 文件')
    offset = 12
    gltf, blob = None, b''
    while offset < length:
        chunk_length, chunk_type = struct.unpack_from('<I4s', data, offset)
        offset += 8
        chunk = data[offset:offset + chunk_length]
        offset += chunk_length
        if chunk_type == b'JSON':
            gltf = json.loads(chunk.decode('utf-8'))
        elif chunk_type == b'BIN\x00':
            blob = chunk
    return gltf, blob


def read_accessor(gltf, blob, accessor_index):
    """读取非交错 accessor 的数据，返回 tuple。"""
    accessor = gltf['accessors'][accessor_index]
    view = gltf['bufferViews'][accessor['bufferView']]
    start = view.get('byteOffset', 0) + accessor.get('byteOffset', 0)
    count = accessor['count'] * NUM_COMPONENTS[accessor['type']]
    fmt = COMPONENT_FORMAT[accessor['componentType']]
    return struct.unpack_from('<' + fmt * count, blob, start)

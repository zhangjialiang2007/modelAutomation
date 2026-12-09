import type { Mat4, Vec3, Vec4 } from "./types";

/** 4×4 单位矩阵（列主序）。 */
export function identityMatrix(): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

/** 由平移、旋转四元数与缩放组合局部矩阵（列主序）。 */
export function composeMatrix(translation: Vec3, rotation: Vec4, scale: Vec3): Mat4 {
  const [x, y, z, w] = rotation;
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;
  const [sx, sy, sz] = scale;
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    translation[0], translation[1], translation[2], 1,
  ];
}

/** 列主序矩阵相乘：返回 a × b。 */
export function multiplyMatrices(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16).fill(0);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[col * 4 + k];
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

/** 用高斯消元求 4×4 逆矩阵；奇异矩阵返回 null。 */
export function invertMatrix(matrix: Mat4): Mat4 | null {
  const rows = Array.from({ length: 4 }, (_, row) =>
    Array.from({ length: 4 }, (_, col) => matrix[col * 4 + row]),
  );
  const augmented = rows.map((row, index) => [
    ...row,
    ...Array.from({ length: 4 }, (_, col) => (col === index ? 1 : 0)),
  ]);

  for (let col = 0; col < 4; col++) {
    let pivot = col;
    for (let row = col + 1; row < 4; row++) {
      if (Math.abs(augmented[row][col]) > Math.abs(augmented[pivot][col])) pivot = row;
    }
    if (Math.abs(augmented[pivot][col]) < 1e-12) return null;
    [augmented[col], augmented[pivot]] = [augmented[pivot], augmented[col]];

    const divisor = augmented[col][col];
    for (let index = 0; index < 8; index++) augmented[col][index] /= divisor;
    for (let row = 0; row < 4; row++) {
      if (row === col) continue;
      const factor = augmented[row][col];
      for (let index = 0; index < 8; index++) augmented[row][index] -= factor * augmented[col][index];
    }
  }

  const inverse = augmented.map((row) => row.slice(4));
  const out = new Array<number>(16);
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) out[col * 4 + row] = inverse[row][col];
  }
  return out;
}

/** 用列主序矩阵变换点。 */
export function transformPoint(matrix: Mat4, point: Vec3): Vec3 {
  return [
    matrix[0] * point[0] + matrix[4] * point[1] + matrix[8] * point[2] + matrix[12],
    matrix[1] * point[0] + matrix[5] * point[1] + matrix[9] * point[2] + matrix[13],
    matrix[2] * point[0] + matrix[6] * point[1] + matrix[10] * point[2] + matrix[14],
  ];
}

/** 判断矩阵是否近似单位矩阵。 */
export function isIdentityMatrix(matrix: Mat4, epsilon = 1e-6): boolean {
  const identity = identityMatrix();
  return matrix.every((value, index) => Math.abs(value - identity[index]) <= epsilon);
}

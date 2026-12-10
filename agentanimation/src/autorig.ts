import * as THREE from 'three';
import type { SkeletonRole } from './types';

export interface AutoRigResult {
  skeleton: THREE.Skeleton;
  bones: THREE.Bone[];
  skinnedMeshes: THREE.SkinnedMesh[];
}

export interface AutoRigOptions {
  /** T 姿势手臂水平；A 姿势手臂向下约 45°。 */
  bindPose?: 'T' | 'A';
}

interface BoneSpec {
  name: string;
  role: SkeletonRole;
  worldPosition: THREE.Vector3;
  parentIndex: number;
}

interface Landmarks {
  center: THREE.Vector3;
  width: number;
  depth: number;
  height: number;
  minY: number;
  maxY: number;
  headBottomY: number;
  shoulderY: number;
  hipY: number;
  kneeY: number;
  ankleY: number;
  torsoHalfWidth: number;
  armReach: number;
  legOffset: number;
  leftArmBox: THREE.Box3 | null;
  rightArmBox: THREE.Box3 | null;
  leftLegBox: THREE.Box3 | null;
  rightLegBox: THREE.Box3 | null;
  headBox: THREE.Box3 | null;
}

interface Segment {
  start: THREE.Vector3;
  end: THREE.Vector3;
}

/** 人形标准骨架：骨盆 → 脊柱 → 头；骨盆 → 大腿 → 小腿 → 脚；脊柱 → 锁骨 → 上臂 → 前臂 → 手。 */
const ROLE_ORDER: SkeletonRole[] = [
  'hips',
  'spine',
  'head',
  'leftClavicle',
  'leftUpperArm',
  'leftForearm',
  'leftHand',
  'rightClavicle',
  'rightUpperArm',
  'rightForearm',
  'rightHand',
  'leftThigh',
  'leftCalf',
  'leftFoot',
  'rightThigh',
  'rightCalf',
  'rightFoot',
];

const ROLE_PARENT: Partial<Record<SkeletonRole, SkeletonRole>> = {
  spine: 'hips',
  head: 'spine',
  leftClavicle: 'spine',
  leftUpperArm: 'leftClavicle',
  leftForearm: 'leftUpperArm',
  leftHand: 'leftForearm',
  rightClavicle: 'spine',
  rightUpperArm: 'rightClavicle',
  rightForearm: 'rightUpperArm',
  rightHand: 'rightForearm',
  leftThigh: 'hips',
  leftCalf: 'leftThigh',
  leftFoot: 'leftCalf',
  rightThigh: 'hips',
  rightCalf: 'rightThigh',
  rightFoot: 'rightCalf',
};

const ROLE_NAMES: Partial<Record<SkeletonRole, string>> = {
  hips: 'Hips',
  spine: 'Spine',
  head: 'Head',
  leftClavicle: 'LeftClavicle',
  leftUpperArm: 'LeftUpperArm',
  leftForearm: 'LeftForearm',
  leftHand: 'LeftHand',
  rightClavicle: 'RightClavicle',
  rightUpperArm: 'RightUpperArm',
  rightForearm: 'RightForearm',
  rightHand: 'RightHand',
  leftThigh: 'LeftThigh',
  leftCalf: 'LeftCalf',
  leftFoot: 'LeftFoot',
  rightThigh: 'RightThigh',
  rightCalf: 'RightCalf',
  rightFoot: 'RightFoot',
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function distanceToSegment(point: THREE.Vector3, start: THREE.Vector3, end: THREE.Vector3): number {
  const sx = end.x - start.x;
  const sy = end.y - start.y;
  const sz = end.z - start.z;
  const lengthSq = sx * sx + sy * sy + sz * sz;
  if (lengthSq < 1e-10) return point.distanceTo(start);
  const t = clamp(
    ((point.x - start.x) * sx + (point.y - start.y) * sy + (point.z - start.z) * sz) / lengthSq,
    0,
    1,
  );
  const dx = point.x - (start.x + sx * t);
  const dy = point.y - (start.y + sy * t);
  const dz = point.z - (start.z + sz * t);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function distanceToSegments(point: THREE.Vector3, segments: Segment[]): number {
  let best = Infinity;
  for (const segment of segments) {
    best = Math.min(best, distanceToSegment(point, segment.start, segment.end));
  }
  return best;
}

function namedBox(meshes: THREE.Mesh[], pattern: RegExp, side?: 'left' | 'right'): THREE.Box3 | null {
  const box = new THREE.Box3();
  for (const mesh of meshes) {
    const name = mesh.name.toLowerCase();
    if (!pattern.test(name)) continue;
    if (side === 'left' && !/left|左/.test(name)) continue;
    if (side === 'right' && !/right|右/.test(name)) continue;
    box.union(new THREE.Box3().setFromObject(mesh));
  }
  return box.isEmpty() ? null : box;
}

/** 用网格语义名、水平切片与比例先验定位人形关节。 */
function analyzeLandmarks(root: THREE.Object3D, meshes: THREE.Mesh[]): Landmarks {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const height = Math.max(size.y, 1e-6);
  const width = Math.max(size.x, 1e-6);
  const depth = Math.max(size.z, 1e-6);
  const spanY = Math.max(box.max.y - box.min.y, 1e-6);

  const sliceCount = 32;
  const counts = new Int32Array(sliceCount);
  const minXs = new Float64Array(sliceCount).fill(Infinity);
  const maxXs = new Float64Array(sliceCount).fill(-Infinity);
  const vertex = new THREE.Vector3();
  for (const mesh of meshes) {
    const position = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const step = Math.max(1, Math.floor(position.count / 4000));
    for (let i = 0; i < position.count; i += step) {
      vertex.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
      const slice = clamp(Math.floor(((vertex.y - box.min.y) / spanY) * sliceCount), 0, sliceCount - 1);
      counts[slice]++;
      minXs[slice] = Math.min(minXs[slice], vertex.x);
      maxXs[slice] = Math.max(maxXs[slice], vertex.x);
    }
  }

  const widths = Array.from({ length: sliceCount }, (_, index) =>
    counts[index] ? maxXs[index] - minXs[index] : 0,
  );
  const maxWidth = Math.max(...widths, 1e-6);
  const bodyStart = Math.floor(sliceCount * 0.35);
  const bodyEnd = Math.max(bodyStart + 1, Math.floor(sliceCount * 0.65));
  const bodyWidth = Math.max(...widths.slice(bodyStart, bodyEnd), maxWidth * 0.15, 1e-6);

  let headSlice = sliceCount - 1;
  while (headSlice > 0 && (!counts[headSlice] || widths[headSlice] < bodyWidth * 0.65)) headSlice--;
  const headBox = namedBox(meshes, /head|头/);
  const headBottomY = headBox
    ? headBox.min.y
    : box.min.y + ((headSlice + 1) / sliceCount) * spanY;

  const leftArmBox = namedBox(meshes, /arm|shoulder|hand|forearm|upperarm|臂|肩|手|前臂|上臂/, 'left');
  const rightArmBox = namedBox(meshes, /arm|shoulder|hand|forearm|upperarm|臂|肩|手|前臂|上臂/, 'right');
  const leftLegBox = namedBox(meshes, /leg|thigh|calf|shin|foot|腿|大腿|小腿|脚/, 'left');
  const rightLegBox = namedBox(meshes, /leg|thigh|calf|shin|foot|腿|大腿|小腿|脚/, 'right');

  const armCenterY = [leftArmBox, rightArmBox]
    .filter((item): item is THREE.Box3 => item !== null)
    .map((item) => item.max.y - (item.max.y - item.min.y) * 0.08);
  const fallbackShoulderY = headBottomY - height * 0.1;
  const shoulderY = clamp(
    armCenterY.length ? armCenterY.reduce((sum, value) => sum + value, 0) / armCenterY.length : fallbackShoulderY,
    box.min.y + height * 0.55,
    headBottomY - height * 0.03,
  );

  let waistSlice = headSlice;
  while (waistSlice > 0 && widths[waistSlice] > bodyWidth * 0.62) waistSlice--;
  const waistY = clamp(
    box.min.y + ((waistSlice + 0.5) / sliceCount) * spanY,
    box.min.y + height * 0.38,
    shoulderY - height * 0.12,
  );
  const hipY = clamp(waistY, box.min.y + height * 0.42, box.min.y + height * 0.56);
  const kneeY = box.min.y + height * 0.26;
  const ankleY = box.min.y + height * 0.065;

  const torsoBox = namedBox(meshes, /torso|chest|spine|body|躯干|胸|身体/);
  const torsoHalfWidth = clamp(
    torsoBox
      ? Math.max(torsoBox.max.x - center.x, center.x - torsoBox.min.x)
      : height * 0.11,
    width * 0.035,
    width * 0.22,
  );

  const armSpan = leftArmBox
    ? Math.max(center.x - leftArmBox.min.x, 0)
    : rightArmBox
      ? Math.max(rightArmBox.max.x - center.x, 0)
      : width * 0.5 - torsoHalfWidth;
  const armReach = clamp(Math.max(armSpan, height * 0.28), height * 0.24, height * 0.55);

  const legSpan = leftLegBox
    ? Math.max(center.x - leftLegBox.getCenter(new THREE.Vector3()).x, 0)
    : rightLegBox
      ? Math.max(rightLegBox.getCenter(new THREE.Vector3()).x - center.x, 0)
      : torsoHalfWidth * 0.55;
  const legOffset = clamp(legSpan, width * 0.03, width * 0.22);

  return {
    center,
    width,
    depth,
    height,
    minY: box.min.y,
    maxY: box.max.y,
    headBottomY,
    shoulderY,
    hipY,
    kneeY,
    ankleY,
    torsoHalfWidth,
    armReach,
    legOffset,
    leftArmBox,
    rightArmBox,
    leftLegBox,
    rightLegBox,
    headBox,
  };
}

/** 依据绑定姿态生成人形关节世界坐标。 */
function anchorForRole(role: SkeletonRole, landmarks: Landmarks, pose: 'T' | 'A'): THREE.Vector3 {
  const { center, height, depth, headBottomY, shoulderY, hipY, kneeY, ankleY, torsoHalfWidth, armReach, legOffset } = landmarks;
  const headCenter = landmarks.headBox
    ? landmarks.headBox.getCenter(new THREE.Vector3())
    : new THREE.Vector3(center.x, (headBottomY + landmarks.maxY) * 0.5, center.z);

  switch (role) {
    case 'hips':
      return new THREE.Vector3(center.x, hipY, center.z);
    case 'spine':
      return new THREE.Vector3(center.x, (hipY + shoulderY) * 0.5, center.z);
    case 'head':
      return headCenter;
    case 'leftClavicle':
      return new THREE.Vector3(center.x - torsoHalfWidth * 0.45, shoulderY + height * 0.018, center.z);
    case 'rightClavicle':
      return new THREE.Vector3(center.x + torsoHalfWidth * 0.45, shoulderY + height * 0.018, center.z);
    case 'leftUpperArm':
      return new THREE.Vector3(center.x - torsoHalfWidth * 0.95, shoulderY, center.z);
    case 'rightUpperArm':
      return new THREE.Vector3(center.x + torsoHalfWidth * 0.95, shoulderY, center.z);
    case 'leftForearm':
      return pose === 'A'
        ? new THREE.Vector3(center.x - torsoHalfWidth - armReach * 0.28, shoulderY - height * 0.14, center.z)
        : new THREE.Vector3(center.x - torsoHalfWidth - armReach * 0.5, shoulderY, center.z);
    case 'rightForearm':
      return pose === 'A'
        ? new THREE.Vector3(center.x + torsoHalfWidth + armReach * 0.28, shoulderY - height * 0.14, center.z)
        : new THREE.Vector3(center.x + torsoHalfWidth + armReach * 0.5, shoulderY, center.z);
    case 'leftHand':
      return pose === 'A'
        ? new THREE.Vector3(center.x - torsoHalfWidth - armReach * 0.46, shoulderY - height * 0.27, center.z)
        : new THREE.Vector3(center.x - torsoHalfWidth - armReach * 0.95, shoulderY, center.z);
    case 'rightHand':
      return pose === 'A'
        ? new THREE.Vector3(center.x + torsoHalfWidth + armReach * 0.46, shoulderY - height * 0.27, center.z)
        : new THREE.Vector3(center.x + torsoHalfWidth + armReach * 0.95, shoulderY, center.z);
    case 'leftThigh':
      return new THREE.Vector3(center.x - legOffset, hipY - height * 0.02, center.z);
    case 'rightThigh':
      return new THREE.Vector3(center.x + legOffset, hipY - height * 0.02, center.z);
    case 'leftCalf':
      return new THREE.Vector3(center.x - legOffset, kneeY, center.z);
    case 'rightCalf':
      return new THREE.Vector3(center.x + legOffset, kneeY, center.z);
    case 'leftFoot':
      return new THREE.Vector3(center.x - legOffset, ankleY, center.z + depth * 0.12);
    case 'rightFoot':
      return new THREE.Vector3(center.x + legOffset, ankleY, center.z + depth * 0.12);
    default:
      return new THREE.Vector3(center.x, hipY, center.z);
  }
}

/** 用区域遮罩避免左臂骨骼抢走躯干顶点、左腿骨骼抢走右腿顶点。 */
function roleMask(role: SkeletonRole, point: THREE.Vector3, landmarks: Landmarks): number {
  const { center, height, headBottomY, shoulderY, hipY, kneeY, ankleY, torsoHalfWidth } = landmarks;
  const dx = point.x - center.x;
  const side = role.startsWith('left') ? -1 : role.startsWith('right') ? 1 : 0;
  const sideX = dx * side;

  if (role === 'hips') {
    return point.y <= hipY + height * 0.1 && point.y >= hipY - height * 0.16 && Math.abs(dx) <= torsoHalfWidth * 1.35 ? 1 : 0;
  }
  if (role === 'spine') {
    return point.y >= hipY - height * 0.05 && point.y <= shoulderY + height * 0.08 && Math.abs(dx) <= torsoHalfWidth * 1.35 ? 1 : 0;
  }
  if (role === 'head') {
    return point.y >= headBottomY - height * 0.03 && Math.abs(dx) <= torsoHalfWidth * 1.8 ? 1 : 0;
  }
  if (role.endsWith('Clavicle')) {
    return point.y >= shoulderY - height * 0.1 && point.y <= shoulderY + height * 0.12 &&
      sideX >= torsoHalfWidth * 0.1 && sideX <= torsoHalfWidth * 1.25 ? 1 : 0;
  }
  if (role.endsWith('UpperArm') || role.endsWith('Forearm') || role.endsWith('Hand')) {
    return sideX >= torsoHalfWidth * 0.65 &&
      point.y >= hipY - height * 0.12 && point.y <= shoulderY + height * 0.16 ? 1 : 0;
  }
  if (role.endsWith('Thigh')) {
    return point.y <= hipY + height * 0.1 && point.y >= kneeY - height * 0.08 &&
      sideX >= -torsoHalfWidth * 0.2 && Math.abs(dx) <= torsoHalfWidth * 1.4 ? 1 : 0;
  }
  if (role.endsWith('Calf')) {
    return point.y <= kneeY + height * 0.1 && point.y >= ankleY - height * 0.06 &&
      sideX >= -torsoHalfWidth * 0.2 && Math.abs(dx) <= torsoHalfWidth * 1.4 ? 1 : 0;
  }
  if (role.endsWith('Foot')) {
    return point.y <= ankleY + height * 0.1 &&
      sideX >= -torsoHalfWidth * 0.2 && Math.abs(dx) <= torsoHalfWidth * 1.4 ? 1 : 0;
  }
  return 1;
}

function specsForRoles(roles: SkeletonRole[], landmarks: Landmarks, pose: 'T' | 'A'): BoneSpec[] {
  const specs: BoneSpec[] = [];
  for (const role of ROLE_ORDER) {
    if (!roles.includes(role)) continue;
    let parentIndex = -1;
    const parentRole = ROLE_PARENT[role];
    if (parentRole && roles.includes(parentRole)) {
      parentIndex = specs.findIndex((spec) => spec.role === parentRole);
    }
    specs.push({
      name: ROLE_NAMES[role] ?? role,
      role,
      worldPosition: anchorForRole(role, landmarks, pose),
      parentIndex,
    });
  }
  return specs;
}

function buildSegments(bones: THREE.Bone[], specs: BoneSpec[], height: number): Segment[][] {
  return bones.map((bone, index) => {
    const start = specs[index].worldPosition;
    const childBones = bone.children.filter((child): child is THREE.Bone => (child as THREE.Bone).isBone);
    if (childBones.length) {
      return childBones.map((child) => ({
        start,
        end: child.getWorldPosition(new THREE.Vector3()),
      }));
    }
    const parent = bone.parent;
    const parentWorld = parent instanceof THREE.Bone
      ? parent.getWorldPosition(new THREE.Vector3())
      : start.clone().add(new THREE.Vector3(0, -1, 0));
    const direction = start.clone().sub(parentWorld);
    if (direction.lengthSq() < 1e-10) direction.set(0, 1, 0);
    return [{ start, end: start.clone().add(direction.normalize().multiplyScalar(height * 0.12)) }];
  });
}

/** 把单个顶点归一到最多 4 根骨骼，权重和为 1。 */
function pickWeights(raw: number[], fallbackIndex: number): { indices: number[]; weights: number[] } {
  const entries = raw
    .map((weight, index) => ({ index, weight }))
    .filter((entry) => Number.isFinite(entry.weight) && entry.weight > 0)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 4);

  if (!entries.length) {
    return { indices: [fallbackIndex, 0, 0, 0], weights: [1, 0, 0, 0] };
  }
  const total = entries.reduce((sum, entry) => sum + entry.weight, 0);
  const normalized = entries.map((entry) => ({ index: entry.index, weight: entry.weight / total }));
  const kept = normalized.filter((entry) => entry.weight >= 0.01);
  const final = kept.length ? kept : [normalized[0]];
  const finalTotal = final.reduce((sum, entry) => sum + entry.weight, 0);
  const indices = [0, 0, 0, 0];
  const weights = [0, 0, 0, 0];
  final.forEach((entry, slot) => {
    indices[slot] = entry.index;
    weights[slot] = entry.weight / finalTotal;
  });
  return { indices, weights };
}

/**
 * 按描述要求的角色创建完整人形骨骼并蒙皮。
 * 骨骼只定义关节位置与父子层级，不渲染；网格通过 skinIndex/skinWeight 绑定。
 */
export function buildAutoRig(
  root: THREE.Object3D,
  roles: SkeletonRole[],
  options: AutoRigOptions = {},
): AutoRigResult | null {
  root.updateMatrixWorld(true);

  const meshes: THREE.Mesh[] = [];
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh) return;
    if (!mesh.geometry?.getAttribute('position')) return;
    meshes.push(mesh);
  });
  if (!meshes.length || !roles.length) return null;

  const landmarks = analyzeLandmarks(root, meshes);
  const pose = options.bindPose ?? 'T';
  const specs = specsForRoles(roles, landmarks, pose);
  if (!specs.length) return null;

  const bones = specs.map((spec) => {
    const bone = new THREE.Bone();
    bone.name = spec.name;
    bone.userData.autoRig = true;
    return bone;
  });

  const localPositions = specs.map((spec) => root.worldToLocal(spec.worldPosition.clone()));
  const offsets = specs.map((spec, index) => {
    const parentLocal = spec.parentIndex >= 0 ? localPositions[spec.parentIndex] : new THREE.Vector3();
    return localPositions[index].clone().sub(parentLocal);
  });
  specs.forEach((spec, index) => {
    const parent = spec.parentIndex >= 0 ? bones[spec.parentIndex] : root;
    bones[index].position.copy(offsets[index]);
    parent.add(bones[index]);
  });

  root.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  const segments = buildSegments(bones, specs, landmarks.height);
  const rawWeights = new Float64Array(bones.length);
  const skinnedMeshes: THREE.SkinnedMesh[] = [];

  meshes.forEach((mesh) => {
    const geometry = mesh.geometry.clone();
    const position = geometry.getAttribute('position') as THREE.BufferAttribute;
    const count = position.count;
    const indices = new Uint16Array(count * 4);
    const weights = new Float32Array(count * 4);
    const vertex = new THREE.Vector3();

    for (let i = 0; i < count; i++) {
      vertex.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);

      let hasMaskedWeight = false;
      rawWeights.fill(0);
      for (let boneIndex = 0; boneIndex < bones.length; boneIndex++) {
        const mask = roleMask(specs[boneIndex].role, vertex, landmarks);
        if (!mask) continue;
        const distance = distanceToSegments(vertex, segments[boneIndex]);
        rawWeights[boneIndex] = 1 / Math.pow(distance + landmarks.height * 0.01, 2);
        hasMaskedWeight = true;
      }

      if (!hasMaskedWeight) {
        let nearest = 0;
        let bestDistance = Infinity;
        for (let boneIndex = 0; boneIndex < bones.length; boneIndex++) {
          const distance = distanceToSegments(vertex, segments[boneIndex]);
          if (distance < bestDistance) {
            bestDistance = distance;
            nearest = boneIndex;
          }
        }
        rawWeights[nearest] = 1;
      }

      const picked = pickWeights(Array.from(rawWeights), 0);
      indices.set(picked.indices, i * 4);
      weights.set(picked.weights, i * 4);
    }

    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(indices, 4));
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));

    const skinned = new THREE.SkinnedMesh(geometry, mesh.material);
    skinned.name = mesh.name;
    skinned.position.copy(mesh.position);
    skinned.quaternion.copy(mesh.quaternion);
    skinned.scale.copy(mesh.scale);
    skinned.userData.autoRig = true;
    [...mesh.children].forEach((child) => skinned.add(child));
    mesh.parent?.add(skinned);
    mesh.parent?.remove(mesh);
    skinned.bind(skeleton, mesh.matrixWorld.clone());
    skinnedMeshes.push(skinned);
  });

  return { skeleton, bones, skinnedMeshes };
}

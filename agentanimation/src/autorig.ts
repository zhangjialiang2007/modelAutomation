import * as THREE from 'three';
import type { SkeletonRole } from './types';

export interface AutoRigResult {
  skeleton: THREE.Skeleton;
  bones: THREE.Bone[];
  skinnedMeshes: THREE.SkinnedMesh[];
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
  height: number;
  headBottomY: number;
  waistY: number;
  anchors: Record<SkeletonRole, THREE.Vector3>;
}

const ROLE_ORDER: SkeletonRole[] = ['hips', 'spine', 'head', 'leftArm', 'rightArm', 'leftLeg', 'rightLeg'];
const ROLE_PARENT: Partial<Record<SkeletonRole, SkeletonRole>> = {
  spine: 'hips',
  head: 'spine',
  leftArm: 'spine',
  rightArm: 'spine',
  leftLeg: 'hips',
  rightLeg: 'hips',
};

function distanceToSegment(point: THREE.Vector3, start: THREE.Vector3, end: THREE.Vector3): number {
  const sx = end.x - start.x;
  const sy = end.y - start.y;
  const sz = end.z - start.z;
  const lengthSq = sx * sx + sy * sy + sz * sz;
  if (lengthSq < 1e-10) return point.distanceTo(start);
  const t = THREE.MathUtils.clamp(
    ((point.x - start.x) * sx + (point.y - start.y) * sy + (point.z - start.z) * sz) / lengthSq,
    0,
    1,
  );
  const dx = point.x - (start.x + sx * t);
  const dy = point.y - (start.y + sy * t);
  const dz = point.z - (start.z + sz * t);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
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

/** 用网格语义名与水平切片识别头/肩/腰，得到各部位骨骼的落点。 */
function analyzeLandmarks(root: THREE.Object3D, meshes: THREE.Mesh[]): Landmarks {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const height = Math.max(size.y, size.x, size.z, 0.1);
  const width = Math.max(size.x, size.z, height * 0.2);
  const spanY = Math.max(box.max.y - box.min.y, 1e-6);

  const sliceCount = 24;
  const counts = new Int32Array(sliceCount);
  const minXs = new Float64Array(sliceCount).fill(Infinity);
  const maxXs = new Float64Array(sliceCount).fill(-Infinity);
  const vertex = new THREE.Vector3();
  for (const mesh of meshes) {
    const position = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const step = Math.max(1, Math.floor(position.count / 2000));
    for (let i = 0; i < position.count; i += step) {
      vertex.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
      const slice = THREE.MathUtils.clamp(
        Math.floor(((vertex.y - box.min.y) / spanY) * sliceCount),
        0,
        sliceCount - 1,
      );
      counts[slice]++;
      minXs[slice] = Math.min(minXs[slice], vertex.x);
      maxXs[slice] = Math.max(maxXs[slice], vertex.x);
    }
  }

  const widths = Array.from({ length: sliceCount }, (_, index) =>
    counts[index] ? maxXs[index] - minXs[index] : 0,
  );
  const maxWidth = Math.max(...widths, 1e-6);

  let headSlice = sliceCount - 1;
  while (headSlice > 0 && (!counts[headSlice] || widths[headSlice] < maxWidth * 0.55)) headSlice--;
  let headBottomY = box.min.y + ((headSlice + 1) / sliceCount) * spanY;
  const headBox = namedBox(meshes, /head|头/);
  if (headBox) headBottomY = headBox.min.y;

  let shoulderSlice = headSlice;
  while (shoulderSlice > 0 && widths[shoulderSlice] < maxWidth * 0.78) shoulderSlice--;
  const shoulderY = Math.min(
    box.min.y + ((shoulderSlice + 0.5) / sliceCount) * spanY,
    headBottomY - height * 0.02,
  );

  let waistSlice = shoulderSlice;
  while (waistSlice > 0 && widths[waistSlice] > maxWidth * 0.6) waistSlice--;
  const waistY = THREE.MathUtils.clamp(
    box.min.y + ((waistSlice + 0.5) / sliceCount) * spanY,
    box.min.y + height * 0.1,
    shoulderY - height * 0.05,
  );

  const armY = Math.min(shoulderY, headBottomY - height * 0.05);
  const armPattern = /arm|shoulder|hand|臂|肩|手/;
  const leftArm = namedBox(meshes, armPattern, 'left')?.getCenter(new THREE.Vector3()) ??
    new THREE.Vector3(center.x - width * 0.4, armY, center.z);
  const rightArm = namedBox(meshes, armPattern, 'right')?.getCenter(new THREE.Vector3()) ??
    new THREE.Vector3(center.x + width * 0.4, armY, center.z);
  leftArm.y = Math.min(leftArm.y, headBottomY - height * 0.02);
  rightArm.y = Math.min(rightArm.y, headBottomY - height * 0.02);

  const legY = box.min.y + (waistY - box.min.y) * 0.5;
  const legPattern = /leg|thigh|calf|foot|腿|脚/;
  const leftLeg = namedBox(meshes, legPattern, 'left')?.getCenter(new THREE.Vector3()) ??
    new THREE.Vector3(center.x - width * 0.2, legY, center.z);
  const rightLeg = namedBox(meshes, legPattern, 'right')?.getCenter(new THREE.Vector3()) ??
    new THREE.Vector3(center.x + width * 0.2, legY, center.z);

  return {
    center,
    width,
    height,
    headBottomY,
    waistY,
    anchors: {
      hips: new THREE.Vector3(center.x, box.min.y + height * 0.05, center.z),
      spine: new THREE.Vector3(center.x, (waistY + headBottomY) / 2, center.z),
      head: headBox
        ? headBox.getCenter(new THREE.Vector3())
        : new THREE.Vector3(center.x, headBottomY + height * 0.08, center.z),
      leftArm,
      rightArm,
      leftLeg,
      rightLeg,
    },
  };
}

function roleMask(role: SkeletonRole, point: THREE.Vector3, landmarks: Landmarks): number {
  const { center, width, height, headBottomY, waistY } = landmarks;
  switch (role) {
    case 'hips':
      return point.y <= waistY + height * 0.05 ? 1 : 0;
    case 'spine':
      return point.y > waistY - height * 0.05 && Math.abs(point.x - center.x) < width * 0.28 ? 1 : 0;
    case 'head':
      return point.y >= headBottomY ? 1 : 0;
    case 'leftArm':
      return point.y < headBottomY - height * 0.01 && point.x < center.x - width * 0.1 ? 1 : 0;
    case 'rightArm':
      return point.y < headBottomY - height * 0.01 && point.x > center.x + width * 0.1 ? 1 : 0;
    case 'leftLeg':
      return point.y <= waistY && point.x < center.x ? 1 : 0;
    case 'rightLeg':
      return point.y <= waistY && point.x >= center.x ? 1 : 0;
  }
}

function specsForRoles(roles: SkeletonRole[], landmarks: Landmarks): BoneSpec[] {
  const { anchors } = landmarks;
  const names: Record<SkeletonRole, string> = {
    hips: 'AutoHips',
    spine: 'AutoSpine',
    head: 'AutoHead',
    leftArm: 'AutoLeftArm',
    rightArm: 'AutoRightArm',
    leftLeg: 'AutoLeftLeg',
    rightLeg: 'AutoRightLeg',
  };
  const specs: BoneSpec[] = [];
  for (const role of ROLE_ORDER) {
    if (!roles.includes(role)) continue;
    let parentIndex = -1;
    const parentRole = ROLE_PARENT[role];
    if (parentRole && roles.includes(parentRole)) {
      parentIndex = specs.findIndex((spec) => spec.role === parentRole);
    }
    specs.push({ name: names[role], role, worldPosition: anchors[role], parentIndex });
  }
  return specs;
}

/**
 * 按描述要求的角色创建骨骼并蒙皮。只创建 roles 中列出的骨骼，
 * 使生成的骨骼结构与用户描述一致。
 */
export function buildAutoRig(root: THREE.Object3D, roles: SkeletonRole[]): AutoRigResult | null {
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
  const specs = specsForRoles(roles, landmarks);
  const bones = specs.map((spec) => {
    const bone = new THREE.Bone();
    bone.name = spec.name;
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
  const segments = bones.map((bone, index) => {
    const start = specs[index].worldPosition;
    const child = bone.children.find((item): item is THREE.Bone => (item as THREE.Bone).isBone);
    const end = child
      ? child.getWorldPosition(new THREE.Vector3())
      : start.clone().add(new THREE.Vector3(0, landmarks.height * 0.25, 0));
    return { start, end };
  });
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

      rawWeights.fill(0);
      for (let boneIndex = 0; boneIndex < bones.length; boneIndex++) {
        const mask = roleMask(specs[boneIndex].role, vertex, landmarks);
        if (!mask) continue;
        const distance = distanceToSegment(vertex, segments[boneIndex].start, segments[boneIndex].end);
        rawWeights[boneIndex] = mask / Math.pow(distance + 0.01, 2);
      }

      let firstIndex = 0;
      let secondIndex = 0;
      let firstWeight = 0;
      let secondWeight = 0;
      for (let boneIndex = 0; boneIndex < bones.length; boneIndex++) {
        const weight = rawWeights[boneIndex];
        if (weight > firstWeight) {
          secondWeight = firstWeight;
          secondIndex = firstIndex;
          firstWeight = weight;
          firstIndex = boneIndex;
        } else if (weight > secondWeight) {
          secondWeight = weight;
          secondIndex = boneIndex;
        }
      }

      if (firstWeight === 0) {
        let bestDistance = Infinity;
        for (let boneIndex = 0; boneIndex < bones.length; boneIndex++) {
          if (specs[boneIndex].role.endsWith('Arm') && vertex.y > landmarks.headBottomY) continue;
          const distance = distanceToSegment(vertex, segments[boneIndex].start, segments[boneIndex].end);
          if (distance < bestDistance) {
            bestDistance = distance;
            firstIndex = boneIndex;
          }
        }
        secondIndex = firstIndex;
        firstWeight = 1;
        secondWeight = 0;
      }

      const total = firstWeight + secondWeight;
      indices.set([firstIndex, secondIndex, 0, 0], i * 4);
      weights.set([firstWeight / total, secondWeight / total, 0, 0], i * 4);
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
    skinned.bind(skeleton, mesh.matrixWorld.clone());

    mesh.parent?.add(skinned);
    mesh.parent?.remove(mesh);
    skinnedMeshes.push(skinned);
  });

  return { skeleton, bones, skinnedMeshes };
}

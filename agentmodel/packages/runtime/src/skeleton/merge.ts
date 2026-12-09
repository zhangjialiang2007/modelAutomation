import { anchorForRole } from "./binding";
import { composeMatrix, invertMatrix } from "./matrix";
import type {
  BindPose,
  BoneBindPose,
  ExistingSkeleton,
  GeometryAnalysis,
  SkeletonTree,
  Vec3,
  VertexWeights,
  WeightData,
  WeightMergeReport,
} from "./types";

const IDENTITY_QUATERNION = [0, 0, 0, 1] as const;
const UNIT_SCALE: Vec3 = [1, 1, 1];

function worldPosition(matrix: readonly number[]): Vec3 {
  return [matrix[12], matrix[13], matrix[14]];
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

/** 合并绑定姿态：已有骨骼矩阵原样保留，新骨骼相对父节点计算局部平移。 */
export function mergeBindPose(
  existing: ExistingSkeleton,
  tree: SkeletonTree,
  geometry: GeometryAnalysis,
): BindPose {
  const existingById = new Map(existing.bones.map((bone) => [bone.id, bone]));
  const worldPositions = new Map<string, Vec3>();
  const bones: BoneBindPose[] = [];

  tree.bones.forEach((bone, index) => {
    const preserved = existingById.get(bone.id);
    if (preserved) {
      worldPositions.set(bone.id, worldPosition(preserved.worldMatrix));
      bones.push(preserved);
      return;
    }

    const world = anchorForRole(bone.role, bone.id, index, geometry);
    const parentWorld = bone.parentId ? worldPositions.get(bone.parentId) : undefined;
    const worldMatrix = composeMatrix(world, [...IDENTITY_QUATERNION], [...UNIT_SCALE]);
    const inverseBindMatrix = invertMatrix(worldMatrix);
    if (!inverseBindMatrix) throw new Error(`新增骨骼 ${bone.id} 的世界矩阵不可逆`);
    worldPositions.set(bone.id, world);
    bones.push({
      id: bone.id,
      localTranslation: parentWorld ? sub(world, parentWorld) : world,
      localRotation: [...IDENTITY_QUATERNION],
      localScale: [...UNIT_SCALE],
      worldMatrix,
      inverseBindMatrix,
    });
  });

  return { bones, reused: existing.bones.length > 0, reason: "保留已有绑定姿态并补全新增骨骼" };
}

export interface MergeWeightsResult {
  weights: WeightData;
  changedVertices: number;
}

/** 合并权重：旧权重冻结，只为新增骨骼追加影响并重归一。 */
export function mergeWeights(
  existingWeights: WeightData | undefined,
  generated: WeightData,
  preservedBoneCount: number,
  threshold = 0.01,
): MergeWeightsResult {
  if (!existingWeights) return { weights: generated, changedVertices: 0 };

  const vertices = generated.vertices.map((vertex, index) => {
    const preserved = existingWeights.vertices[index];
    if (!preserved) return vertex;
    const base = preserved.indices.slice(0, preserved.count).map((joint, slot) => ({
      joint,
      weight: preserved.weights[slot],
    }));
    const additions = vertex.indices
      .slice(0, vertex.count)
      .filter((joint, slot) => joint >= preservedBoneCount && vertex.weights[slot] > threshold)
      .map((joint, slot) => ({ joint, weight: vertex.weights[slot] }));

    if (!additions.length) return preserved;

    const combined = [...base, ...additions]
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 4)
      .filter((item) => item.weight > threshold);
    const total = combined.reduce((sum, item) => sum + item.weight, 0);
    if (total <= 1e-8) return preserved;
    return normalizeVertex(combined, total);
  });

  return {
    weights: {
      vertices,
      threshold,
      fallbackCount: generated.fallbackCount,
      trimmedCount: generated.trimmedCount,
    },
    changedVertices: vertices.filter((vertex, index) => vertex !== existingWeights.vertices[index]).length,
  };
}

function normalizeVertex(items: Array<{ joint: number; weight: number }>, total: number): VertexWeights {
  const indices: [number, number, number, number] = [0, 0, 0, 0];
  const weights: [number, number, number, number] = [0, 0, 0, 0];
  items.forEach((item, slot) => {
    indices[slot] = item.joint;
    weights[slot] = item.weight / total;
  });
  return { indices, weights, count: items.length };
}

/** 生成权重合并报告。 */
export function buildWeightMergeReport(
  preservedBones: string[],
  addedBones: string[],
  result: MergeWeightsResult,
  generated: WeightData,
): WeightMergeReport {
  return {
    preservedBones,
    addedBones,
    changedVertices: result.changedVertices,
    trimmed: generated.trimmedCount,
    fallbacks: generated.fallbackCount,
  };
}

import { identityBindCheck } from "./binding";
import { normalizeSkeletonTree } from "./tree";
import type {
  BindPose,
  SkeletonTree,
  ValidationIssue,
  ValidationReport,
  WeightData,
} from "./types";

export interface ValidateSkeletonOutputInput {
  tree: SkeletonTree;
  bindPose: BindPose;
  weights: WeightData;
  gltf: Record<string, unknown>;
}

/** glTF 输出前的合法性门禁；任一失败项都会阻止产物交付。 */
export function validateSkeletonOutput(input: ValidateSkeletonOutputInput): ValidationReport {
  const checks: Record<string, boolean> = {};
  const issues: ValidationIssue[] = [];

  let treeValid = true;
  try {
    normalizeSkeletonTree(input.tree);
  } catch (error) {
    treeValid = false;
    issues.push({
      code: "TREE_INVALID",
      message: "骨骼树父子关系不合法",
      detail: error instanceof Error ? error.message : String(error),
    });
  }
  checks.treeAcyclic = treeValid;
  checks.parentRelations = treeValid;

  const inverseBindCountMatches = input.bindPose.bones.length === input.tree.bones.length;
  checks.inverseBindMatricesCount = inverseBindCountMatches;
  if (!inverseBindCountMatches) {
    issues.push({
      code: "IBM_COUNT_MISMATCH",
      message: `逆绑定矩阵数量 ${input.bindPose.bones.length} 与 joints 数量 ${input.tree.bones.length} 不一致`,
    });
  }

  const jointCount = input.tree.bones.length;
  const outOfRange = input.weights.vertices.findIndex((vertex) =>
    vertex.indices.slice(0, vertex.count).some((index) => index < 0 || index >= jointCount),
  );
  checks.jointIndicesInRange = outOfRange < 0;
  if (outOfRange >= 0) {
    issues.push({
      code: "JOINT_INDEX_OUT_OF_RANGE",
      message: `顶点 ${outOfRange} 的 joint index 越界`,
      detail: String(input.weights.vertices[outOfRange].indices),
    });
  }

  const invalidWeights = input.weights.vertices.findIndex((vertex) => {
    if (vertex.count < 1 || vertex.count > 4) return true;
    const sum = vertex.weights.slice(0, vertex.count).reduce((total, weight) => total + weight, 0);
    return Math.abs(sum - 1) > 1e-4;
  });
  checks.weightsNormalized = invalidWeights < 0;
  if (invalidWeights >= 0) {
    issues.push({
      code: "WEIGHT_NOT_NORMALIZED",
      message: `顶点 ${invalidWeights} 的权重未归一或影响数量超过 4`,
    });
  }

  const stableBones = input.bindPose.bones.filter((bone) => !identityBindCheck(bone));
  checks.bindPoseStable = stableBones.length === 0;
  if (stableBones.length) {
    issues.push({
      code: "BIND_POSE_DEFORMED",
      message: `绑定姿态下 ${stableBones.length} 个骨骼产生非零变形`,
      detail: stableBones.map((bone) => bone.id).join("、"),
    });
  }

  const animations = input.gltf.animations;
  const noAnimations = !Array.isArray(animations) || animations.length === 0;
  checks.noAnimations = noAnimations;
  if (!noAnimations) {
    issues.push({ code: "ANIMATION_CHANNEL_PRESENT", message: "输出文件包含动画通道，本阶段不允许生成动画" });
  }

  return { passed: issues.length === 0, checks, issues };
}

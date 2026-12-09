import { roleFromNodeName } from "./intake";
import type {
  BoneRole,
  ExistingSkeleton,
  GeometryAnalysis,
  SkeletonGap,
  SkeletonTree,
  Vec3,
} from "./types";

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** 比较目标拓扑与已有骨架，给出保留项、缺失项与冲突项。 */
export function analyzeSkeletonGap(
  existing: ExistingSkeleton,
  targetTree: SkeletonTree,
  geometry?: GeometryAnalysis,
  description = "",
): SkeletonGap {
  const existingRoles = new Set<BoneRole>(
    existing.bones.length
      ? existing.bones.map((bone) => bone.role)
      : existing.nodes.map((node) => roleFromNodeName(node.name)),
  );
  const targetRoles = targetTree.bones.map((bone) => bone.role);
  const preservedRoles = targetRoles.filter((role) => existingRoles.has(role));
  const missingRoles = targetRoles.filter((role) => !existingRoles.has(role));
  const conflicts: string[] = [];
  const warnings: string[] = [];

  const moveRequested = /移动|挪动|调整.*位置|改变.*位置|重新定位/.test(description);
  if (moveRequested && (existing.bones.length || existing.nodes.length)) {
    conflicts.push("补全模式不允许移动已锁定的节点或骨骼");
  }

  const headGeometry = geometry?.biological.head;
  const headBone = existing.bones.find((bone) => bone.role === "head");
  const headNode = existing.nodes.find((node) => roleFromNodeName(node.name) === "head");
  if (headGeometry && (headBone || headNode)) {
    const headPosition: Vec3 = headBone
      ? [headBone.worldMatrix[12], headBone.worldMatrix[13], headBone.worldMatrix[14]]
      : headNode!.translation;
    const box = geometry!.boundingBox;
    const tolerance = Math.max(box.size[0], box.size[1], box.size[2]) * 0.6;
    if (distance(headPosition, headGeometry) > tolerance) {
      conflicts.push("已有头部节点与几何识别的头部位置冲突");
    }
  }

  if (!existing.bones.length && existing.nodes.length) {
    warnings.push("已有节点未带骨骼或蒙皮信息，仅作为语义证据参与补全");
  }
  return { preservedRoles, missingRoles, conflicts, warnings };
}

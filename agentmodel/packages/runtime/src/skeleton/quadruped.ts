import { normalizeSkeletonTree } from "./tree";
import type { BoneRole, ConstraintSource, SkeletonTree } from "./types";

const QUADRUPED_ROWS: Array<[string, string, BoneRole, string | null, string]> = [
  ["root", "Root", "root", null, "四足动物根骨"],
  ["spine", "Spine", "spine", "root", "脊柱"],
  ["chest", "Chest", "chest", "spine", "胸腔，承载前肢"],
  ["neck", "Neck", "neck", "chest", "颈部"],
  ["head", "Head", "head", "neck", "头部"],
  ["frontLeft", "FrontLeft", "frontLeft", "chest", "左前肢"],
  ["frontRight", "FrontRight", "frontRight", "chest", "右前肢"],
  ["hips", "Hips", "hips", "spine", "骨盆，承载后肢与尾巴"],
  ["hindLeft", "HindLeft", "hindLeft", "hips", "左后肢"],
  ["hindRight", "HindRight", "hindRight", "hips", "右后肢"],
  ["tailBase", "TailBase", "tailBase", "hips", "尾根"],
  ["tailTip", "TailTip", "tailTip", "tailBase", "尾尖"],
];

/** 生成完整四足目标拓扑；只含逻辑关系。 */
export function quadrupedTargetTree(source: ConstraintSource = "semantic"): SkeletonTree {
  return normalizeSkeletonTree({
    rootId: "root",
    bones: QUADRUPED_ROWS.map(([id, name, role, parentId, expectedFunction]) => ({
      id,
      name,
      role,
      parentId,
      expectedFunction,
      source,
    })),
    minBones: 4,
    maxBones: 64,
    warnings: [],
  });
}

/** 按目标角色裁剪拓扑，并补齐这些角色的祖先以避免悬空父节点。 */
export function pruneTreeToRoles(tree: SkeletonTree, roles: BoneRole[]): SkeletonTree {
  const wanted = new Set<BoneRole>(roles);
  // 只补缺失角色的直接父节点作为挂接锚点；更上层由已有骨架或调用方负责。
  for (const bone of tree.bones) {
    if (!wanted.has(bone.role)) continue;
    const parent = tree.bones.find((item) => item.id === bone.parentId);
    if (parent) wanted.add(parent.role);
  }

  const byId = new Map(tree.bones.map((bone) => [bone.id, bone]));
  const kept = tree.bones.filter((bone) => wanted.has(bone.role));
  const top = kept.find((bone) => !bone.parentId || !wanted.has(byId.get(bone.parentId)?.role ?? "custom"))
    ?? kept[0];
  const bones = kept.map((bone) => ({
    ...bone,
    parentId: bone.id === top.id ? null : bone.parentId,
  }));
  return normalizeSkeletonTree({
    rootId: top.id,
    bones,
    minBones: 2,
    maxBones: tree.maxBones,
    warnings: tree.warnings,
  });
}

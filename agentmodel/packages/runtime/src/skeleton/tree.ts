import type { BoneConstraints, BoneRole, SkeletonTree } from "./types";

const VALID_ROLES = new Set<BoneRole>([
  "root", "hips", "spine", "head", "leftArm", "rightArm", "leftLeg", "rightLeg",
  "leftClavicle", "rightClavicle", "leftUpperArm", "rightUpperArm",
  "leftForearm", "rightForearm", "leftHand", "rightHand",
  "leftThigh", "rightThigh", "leftCalf", "rightCalf", "leftFoot", "rightFoot",
  "chest", "neck", "frontLeft", "frontRight", "hindLeft", "hindRight", "tailBase", "tailTip",
  "base", "joint", "end", "custom",
]);

interface NormalizeOptions {
  maxBones?: number;
  allowWarnings?: boolean;
}

type RawBone = Partial<BoneConstraints> & Record<string, unknown>;

/**
 * 将任意来源的骨骼树规范化为仅含逻辑关系的 SkeletonTree。
 * position/rotation/scale 等字段会被直接丢弃。
 */
export function normalizeSkeletonTree(input: unknown, options: NormalizeOptions = {}): SkeletonTree {
  const raw = (input ?? {}) as Partial<SkeletonTree> & { bones?: RawBone[] };
  const rawBones = Array.isArray(raw.bones) ? raw.bones : [];
  if (!rawBones.length) throw new Error("骨骼树为空");

  const seen = new Set<string>();
  const bones: BoneConstraints[] = rawBones.map((item) => {
    const id = typeof item.id === "string" ? item.id : "";
    if (!id) throw new Error("存在缺少 id 的骨骼");
    if (seen.has(id)) throw new Error(`骨骼 id 重复：${id}`);
    seen.add(id);
    return {
      id,
      name: typeof item.name === "string" ? item.name : id,
      role: typeof item.role === "string" && VALID_ROLES.has(item.role as BoneRole)
        ? (item.role as BoneRole)
        : "custom",
      parentId: typeof item.parentId === "string" ? item.parentId : null,
      expectedFunction: typeof item.expectedFunction === "string" ? item.expectedFunction : "",
      source: item.source === "geometry" ? "geometry" : "semantic",
    };
  });

  let rootId = typeof raw.rootId === "string" ? raw.rootId : "";
  if (!seen.has(rootId)) {
    const roots = bones.filter((bone) => bone.parentId === null);
    if (roots.length !== 1) throw new Error("无法唯一确定根节点，请显式指定 rootId");
    rootId = roots[0].id;
  }
  const normalizedBones = bones.map((bone) =>
    bone.id === rootId ? { ...bone, parentId: null } : bone,
  );

  for (const bone of normalizedBones) {
    if (bone.parentId && !seen.has(bone.parentId)) {
      throw new Error(`骨骼 ${bone.id} 的父骨骼 ${bone.parentId} 不存在`);
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const byId = new Map(normalizedBones.map((bone) => [bone.id, bone]));
  const visit = (id: string): void => {
    if (visiting.has(id)) throw new Error(`骨骼树存在环：${id}`);
    if (visited.has(id)) return;
    visiting.add(id);
    const parentId = byId.get(id)?.parentId;
    if (parentId) visit(parentId);
    visiting.delete(id);
    visited.add(id);
  };
  normalizedBones.forEach((bone) => visit(bone.id));

  const minBones = typeof raw.minBones === "number" ? raw.minBones : 2;
  const maxBones = options.maxBones ?? (typeof raw.maxBones === "number" ? Math.min(raw.maxBones, 64) : 64);
  const warnings = Array.isArray(raw.warnings)
    ? raw.warnings.filter((item): item is string => typeof item === "string")
    : [];
  if (normalizedBones.length < minBones) {
    const warning = `骨骼数量 ${normalizedBones.length} 少于最小要求 ${minBones}，需要确认`;
    if (!options.allowWarnings) throw new Error(warning);
    warnings.push(warning);
  }
  if (normalizedBones.length > maxBones) {
    const warning = `骨骼数量 ${normalizedBones.length} 超过可动画上限 ${maxBones}，需要确认`;
    if (!options.allowWarnings) throw new Error(warning);
    warnings.push(warning);
  }

  return { rootId, bones: normalizedBones, minBones, maxBones, warnings };
}

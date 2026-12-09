import { composeMatrix, identityMatrix, invertMatrix, multiplyMatrices } from "./matrix";
import type {
  BindPose,
  BoneBindPose,
  BoneRole,
  GeometryAnalysis,
  Mat4,
  SkeletonTree,
  Vec3,
} from "./types";

const IDENTITY_ROTATION = [0, 0, 0, 1] as const;
const UNIT_SCALE = [1, 1, 1] as const;

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

/** 根据骨骼角色从几何分析结果中取得绑定姿态落点。 */
export function anchorForRole(
  role: BoneRole,
  id: string,
  index: number,
  geometry: GeometryAnalysis,
): Vec3 {
  const { center, min, size } = geometry.boundingBox;
  const bio = geometry.biological;
  const links = geometry.mechanical.links;
  const axes = geometry.mechanical.axes;

  switch (role) {
    case "root":
      return [center[0], min[1] + size[1] * 0.05, center[2]];
    case "hips":
      return [center[0], min[1] + size[1] * 0.12, center[2]];
    case "spine":
      return bio.torso ?? center;
    case "head":
      return bio.head ?? [center[0], min[1] + size[1] * 0.92, center[2]];
    case "leftArm":
      return bio.leftArm ?? [center[0] - size[0] * 0.35, center[1], center[2]];
    case "rightArm":
      return bio.rightArm ?? [center[0] + size[0] * 0.35, center[1], center[2]];
    case "leftLeg":
      return bio.leftLeg ?? [center[0] - size[0] * 0.2, min[1] + size[1] * 0.25, center[2]];
    case "rightLeg":
      return bio.rightLeg ?? [center[0] + size[0] * 0.2, min[1] + size[1] * 0.25, center[2]];
    case "chest":
      return [center[0], min[1] + size[1] * 0.6, center[2]];
    case "neck": {
      const head = bio.head ?? [center[0], min[1] + size[1] * 0.92, center[2]];
      const torso = bio.torso ?? center;
      return [head[0], (head[1] + torso[1]) / 2, head[2]];
    }
    case "frontLeft":
      return [center[0] - size[0] * 0.35, min[1] + size[1] * 0.45, center[2] + size[2] * 0.25];
    case "frontRight":
      return [center[0] + size[0] * 0.35, min[1] + size[1] * 0.45, center[2] + size[2] * 0.25];
    case "hindLeft":
      return [center[0] - size[0] * 0.25, min[1] + size[1] * 0.25, center[2] - size[2] * 0.25];
    case "hindRight":
      return [center[0] + size[0] * 0.25, min[1] + size[1] * 0.25, center[2] - size[2] * 0.25];
    case "tailBase":
      return [center[0], min[1] + size[1] * 0.4, center[2] - size[2] * 0.5];
    case "tailTip":
      return [center[0], min[1] + size[1] * 0.5, center[2] - size[2] * 0.85];
    case "base":
      return links[0] ?? [center[0], min[1], center[2]];
    case "joint": {
      const order = Number(id.match(/\d+/)?.[0] ?? "1");
      return axes[order - 1] ?? links[Math.min(order, Math.max(links.length - 1, 0))] ?? center;
    }
    case "end":
      return links[links.length - 1] ?? [center[0], min[1] + size[1], center[2]];
    default:
      return [
        center[0] + (index % 2 === 0 ? -1 : 1) * size[0] * 0.25,
        min[1] + ((index + 1) / (index + 2)) * size[1],
        center[2],
      ];
  }
}

/**
 * 创建绑定姿态：所有骨骼处于中立姿态，局部平移由父子世界落点相减得到。
 * 逆绑定矩阵与 joints 顺序严格一致。
 */
export function createBindPose(
  tree: SkeletonTree,
  geometry: GeometryAnalysis,
  options: { reuse?: BindPose } = {},
): BindPose {
  if (options.reuse) {
    return { ...options.reuse, reused: true, reason: "复用输入骨架的绑定姿态" };
  }

  const worldPositions = new Map<string, Vec3>();
  tree.bones.forEach((bone, index) => {
    worldPositions.set(bone.id, anchorForRole(bone.role, bone.id, index, geometry));
  });

  const bones: BoneBindPose[] = tree.bones.map((bone) => {
    const world = worldPositions.get(bone.id)!;
    const parentWorld = bone.parentId ? worldPositions.get(bone.parentId) : undefined;
    const localTranslation = parentWorld ? sub(world, parentWorld) : world;
    const worldMatrix = composeMatrix(world, [...IDENTITY_ROTATION], [...UNIT_SCALE]);
    const inverseBindMatrix = invertMatrix(worldMatrix);
    if (!inverseBindMatrix) throw new Error(`骨骼 ${bone.id} 的绑定姿态世界矩阵不可逆`);
    return {
      id: bone.id,
      localTranslation,
      localRotation: [...IDENTITY_ROTATION],
      localScale: [...UNIT_SCALE],
      worldMatrix,
      inverseBindMatrix,
    };
  });

  return { bones, reused: false, reason: "按几何锚点新建中立绑定姿态" };
}

/** 绑定姿态下骨骼变换应为单位矩阵；用于数值化渲染校验。 */
export function bindPoseDeformationMatrix(bone: BoneBindPose): Mat4 {
  return multiplyMatrices(bone.worldMatrix, bone.inverseBindMatrix);
}

export function identityBindCheck(bone: BoneBindPose): boolean {
  return bindPoseDeformationMatrix(bone).every(
    (value, index) => Math.abs(value - identityMatrix()[index]) < 1e-6,
  );
}

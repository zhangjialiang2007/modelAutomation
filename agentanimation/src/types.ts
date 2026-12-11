export type AnimationAction = 'wave' | 'walk' | 'run' | 'jump' | 'turn' | 'idle' | 'stop';

/** skeleton：驱动蒙皮骨骼；node：驱动模型中的普通节点；transform：驱动模型根节点。 */
export type AnimationMode = 'skeleton' | 'node' | 'transform';

export interface AnimationPlan {
  action: AnimationAction;
  mode: AnimationMode;
  duration: number;
  loop: boolean;
  speed: number;
  boneKeywords: string[];
  /** node 模式下用于匹配节点名称的关键词。 */
  nodeKeywords?: string[];
  /** 用户在界面中指定的节点 UUID；优先于 nodeKeywords。 */
  targetNodeId?: string;
  /** 生成该动画计划时依据的骨架结构版本。 */
  structureVersion?: number;
  message?: string;
  source?: 'local' | 'remote';
}

export type SkeletonRole =
  | 'hips'
  | 'spine'
  | 'head'
  | 'leftClavicle'
  | 'rightClavicle'
  | 'leftUpperArm'
  | 'rightUpperArm'
  | 'leftForearm'
  | 'rightForearm'
  | 'leftHand'
  | 'rightHand'
  | 'leftThigh'
  | 'rightThigh'
  | 'leftCalf'
  | 'rightCalf'
  | 'leftFoot'
  | 'rightFoot'
  // 旧版简化骨架角色，保留用于读取旧模型。
  | 'leftArm'
  | 'rightArm'
  | 'leftLeg'
  | 'rightLeg';

/** 人形标准骨架的角色顺序，也是骨骼树创建顺序。 */
export const HUMANOID_SKELETON_ROLES: SkeletonRole[] = [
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

/** 骨骼摘要：骨架结构对外暴露的最小信息。 */
export interface SkeletonBoneSummary {
  name: string;
  role: SkeletonRole;
  parent: string | null;
  restPosition: [number, number, number];
  restQuaternion: [number, number, number, number];
}

/** 第一步产出的骨架结构摘要，作为第二步的唯一结构输入。 */
export interface SkeletonStructure {
  version: number;
  roles: SkeletonRole[];
  bones: SkeletonBoneSummary[];
  skinnedMeshes: string[];
  createdBy: 'model' | 'auto';
  preferredArm: 'auto' | 'left' | 'right';
  /** 累计的手臂位置偏移（相对首次构建，单位为模型尺度比例）。 */
  armOffset: [number, number];
  /** 累计的大腿/小腿长度倍率；1 表示首次构建时的长度。 */
  legScale?: [number, number];
  message: string;
}

/** 第一步后端返回的骨架构建计划；实际骨骼创建仍在浏览器完成。 */
export interface SkeletonPlan {
  roles: SkeletonRole[];
  boneKeywords: string[];
  constraints: { keepHeadOnSpine: boolean; preferFullSkeleton: boolean };
  /** 绑定姿态基准；T 姿势手臂水平，A 姿势手臂自然下垂。 */
  bindPose?: 'T' | 'A';
  message: string;
  source?: 'local' | 'remote';
}

/** 某个步骤的界面状态，切换 Tab 时不丢失。 */
export interface StageState<T> {
  input: string;
  step: string;
  percent: number;
  message: string;
  error: boolean;
  busy: boolean;
  result: T | null;
}

/** 第二步结果，记录其依赖的骨架版本是否过期。 */
export interface AnimationStageResult {
  plan: AnimationPlan;
  tuning: AnimationTuning;
  structureVersion: number;
  stale: boolean;
}

/** 同一动作上的持续调优参数，由交互反馈逐步修改。 */
export interface AnimationTuning {
  /** 动作幅度倍率。 */
  amplitude: number;
  /** 优先使用的手臂侧别。 */
  armSide: 'auto' | 'left' | 'right';
  /** 手臂静态抬升角度（弧度）。 */
  lift: number;
}

export function createDefaultTuning(): AnimationTuning {
  return { amplitude: 1, armSide: 'auto', lift: 0 };
}

/** glTF 场景节点信息（保留局部位姿，供动画生成与后续大模型解析使用）。 */
export interface ModelNodeInfo {
  id: string;
  name: string;
  type: string;
  parent: string | null;
  children: string[];
  position: [number, number, number];
  quaternion: [number, number, number, number];
  scale: [number, number, number];
}

/** 骨骼信息，含绑定姿态及是否被 SkinnedMesh.skeleton 引用。 */
export interface ModelBoneInfo {
  name: string;
  parent: string | null;
  children: string[];
  restPosition: [number, number, number];
  restQuaternion: [number, number, number, number];
  skinned: boolean;
}

/** 蒙皮信息：网格、骨骼根节点与参与蒙皮的骨骼列表。 */
export interface ModelSkinInfo {
  mesh: string;
  root: string | null;
  bones: string[];
}

/** 模型内置动画片段信息。 */
export interface ModelAnimationInfo {
  name: string;
  duration: number;
  tracks: number;
  targets: string[];
}

export interface ModelInfo {
  name: string;
  bones: string[];
  clips: string[];
  nodes: ModelNodeInfo[];
  boneDetails: ModelBoneInfo[];
  skins: ModelSkinInfo[];
  animations: ModelAnimationInfo[];
  /** 是否存在可用于骨骼动画的蒙皮骨骼。 */
  skeletonReady: boolean;
  /** 骨骼节点是否由系统按模型外形自动创建。 */
  autoRigged: boolean;
}

/** 关键帧编辑的目标变换类型。 */
export type AnimationTransformType = 'translation' | 'rotation' | 'scale';

/** 关键帧之间的插值方式。 */
export type KeyframeEasing = 'linear' | 'easeInOut';

/**
 * 单个关键帧。
 * translation / scale 的 value 为 [x, y, z]；rotation 为四元数 [x, y, z, w]。
 */
export interface Keyframe {
  time: number;
  value: number[];
  easing: KeyframeEasing;
}

/** 动画通道 = 节点（骨骼 UUID）+ 变换类型 + 时间-值关键帧。 */
export interface AnimationChannel {
  nodeId: string;
  nodeName: string;
  /** 骨骼角色，用于校验与预设；普通节点可缺省。 */
  role?: SkeletonRole;
  transformType: AnimationTransformType;
  keyframes: Keyframe[];
}

/** 一段独立动画片段。 */
export interface AnimationClipData {
  id: string;
  name: string;
  duration: number;
  loop: boolean;
  channels: AnimationChannel[];
}

export type ValidationSeverity = 'pass' | 'warning' | 'error';

/** 单条校验问题，带片段与节点定位。 */
export interface ValidationIssue {
  severity: ValidationSeverity;
  code: string;
  message: string;
  clipId: string;
  clipName: string;
  nodeName?: string;
  frame?: number;
}

export interface ValidationReport {
  issues: ValidationIssue[];
  /** 是否通过导出闸门（无 error）。 */
  ready: boolean;
}

/** 预设动作定义。 */
export interface ActionPreset {
  id: string;
  label: string;
  action: AnimationAction;
  duration: number;
  loop: boolean;
  description: string;
}

/** 预设套用后产出的通道草稿与提示。 */
export interface PresetApplyResult {
  channels: AnimationChannel[];
  warnings: string[];
}

/** 可编辑目标（骨骼或普通节点），供骨骼选择列表使用。 */
export interface AnimationTarget {
  id: string;
  name: string;
  role?: SkeletonRole;
  /** 是否为参与蒙皮的骨骼。 */
  isBone: boolean;
}

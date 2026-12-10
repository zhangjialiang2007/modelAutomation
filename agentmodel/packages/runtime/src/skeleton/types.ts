/** 三维向量，顺序为 x/y/z。 */
export type Vec3 = [number, number, number];

/** 四元数，顺序为 x/y/z/w。 */
export type Vec4 = [number, number, number, number];

/** 4×4 矩阵，按 glTF 约定使用列主序，共 16 个数字。 */
export type Mat4 = number[];

export type Vec2 = [number, number];

export type ModelCategory = "humanoid" | "mechanical" | "quadruped" | "unknown";

export type BoneRole =
  | "root"
  | "hips"
  | "spine"
  | "head"
  | "leftArm"
  | "rightArm"
  | "leftLeg"
  | "rightLeg"
  | "leftClavicle"
  | "rightClavicle"
  | "leftUpperArm"
  | "rightUpperArm"
  | "leftForearm"
  | "rightForearm"
  | "leftHand"
  | "rightHand"
  | "leftThigh"
  | "rightThigh"
  | "leftCalf"
  | "rightCalf"
  | "leftFoot"
  | "rightFoot"
  | "chest"
  | "neck"
  | "frontLeft"
  | "frontRight"
  | "hindLeft"
  | "hindRight"
  | "tailBase"
  | "tailTip"
  | "base"
  | "joint"
  | "end"
  | "custom";

export type ConstraintSource = "semantic" | "geometry" | "merged";

/** 单个骨骼的逻辑约束；不包含任何位置或变换。 */
export interface BoneConstraints {
  id: string;
  name: string;
  role: BoneRole;
  parentId: string | null;
  expectedFunction: string;
  source: ConstraintSource;
}

/** 骨骼树：仅表达父子层级与数量约束。 */
export interface SkeletonTree {
  rootId: string;
  bones: BoneConstraints[];
  minBones: number;
  maxBones: number;
  warnings: string[];
}

/** 语义与几何合并后的拓扑计划，是后续绑定阶段的唯一结构输入。 */
export interface TopologyPlan {
  category: ModelCategory;
  tree: SkeletonTree;
  sources: Record<string, ConstraintSource>;
  conflicts: string[];
  message: string;
}

export interface BoundingBox {
  min: Vec3;
  max: Vec3;
  center: Vec3;
  size: Vec3;
}

export interface PrincipalDirections {
  primary: Vec3;
  secondary: Vec3;
  tertiary: Vec3;
}

export type PartKind =
  | "head"
  | "torso"
  | "arm"
  | "leg"
  | "frontLeg"
  | "hindLeg"
  | "tail"
  | "link"
  | "axis"
  | "unknown";

export interface GeometryPart {
  id: string;
  name?: string;
  kind: PartKind;
  centroid: Vec3;
  boundingBox: BoundingBox;
  /** 该部件的来源：语义名匹配或纯几何推断。 */
  source: "semantic" | "geometry";
}

/** 中性网格输入，避免 runtime 直接依赖浏览器或特定 glTF 库类型。 */
export interface SkeletonMeshInput {
  name: string;
  /** 顶点坐标，长度为顶点数 × 3。 */
  positions: Float32Array | number[];
  /** 三角形索引，可选；缺省时按顶点顺序处理。 */
  indices?: ArrayLike<number>;
  /** 部件分组；每组包含属于该部件的顶点索引。 */
  groups?: Array<{ name?: string; indices: number[] }>;
}

export interface GeometryAnalysis {
  boundingBox: BoundingBox;
  principalDirections: PrincipalDirections;
  parts: GeometryPart[];
  biological: Partial<Record<"head" | "torso" | "leftArm" | "rightArm" | "leftLeg" | "rightLeg", Vec3>>;
  mechanical: { links: Vec3[]; axes: Vec3[] };
  sampledVertices: number;
  totalVertices: number;
  sampleRate: number;
  /** 每个候选锚点的来源标记。 */
  sources: Record<string, "semantic" | "geometry">;
}

/** 单个骨骼在绑定姿态下的局部变换与推导出的世界/逆绑定矩阵。 */
export interface BoneBindPose {
  id: string;
  localTranslation: Vec3;
  localRotation: Vec4;
  localScale: Vec3;
  /** 列主序世界矩阵。 */
  worldMatrix: Mat4;
  /** 列主序逆绑定矩阵。 */
  inverseBindMatrix: Mat4;
}

export interface BindPose {
  bones: BoneBindPose[];
  /** 复用已有骨架时为 true。 */
  reused: boolean;
  /** 重建或复用原因。 */
  reason?: string;
}

/** 源 glTF 输入：GLB 字节、base64 字符串或 glTF JSON + bin。 */
export type SourceGltfInput =
  | Uint8Array
  | ArrayBuffer
  | string
  | { json: Record<string, unknown>; bin?: Uint8Array };

/** 已有节点的最小描述，用于锁定与节点映射。 */
export interface ExistingNodeInfo {
  id: string;
  name: string;
  index: number;
  parentIndex: number | null;
  translation: Vec3;
  rotation: Vec4;
  scale: Vec3;
}

/** 已有骨骼：既包含逻辑信息，也包含绑定姿态数据。 */
export interface ExistingBoneInfo extends BoneBindPose {
  role: BoneRole;
  parentId: string | null;
  nodeIndex: number;
}

/** 已有骨架摘要，作为补全模式的输入。 */
export interface ExistingSkeleton {
  nodes: ExistingNodeInfo[];
  bones: ExistingBoneInfo[];
  weights?: WeightData;
}

/** 目标拓扑与已有骨架的差异结果。 */
export interface SkeletonGap {
  preservedRoles: BoneRole[];
  missingRoles: BoneRole[];
  conflicts: string[];
  warnings: string[];
}

/** 权重合并报告。 */
export interface WeightMergeReport {
  preservedBones: string[];
  addedBones: string[];
  changedVertices: number;
  trimmed: number;
  fallbacks: number;
}

/** 节点索引映射报告。 */
export interface NodeMappingReport {
  preserved: Array<{ id: string; index: number }>;
  added: Array<{ id: string; index: number }>;
}

export type WeightStrategy = "distance" | "heat" | "laplacian" | "ai";

/** 单顶点的四个骨骼槽位；不足四个时用有效槽位数量标识。 */
export interface VertexWeights {
  indices: [number, number, number, number];
  weights: [number, number, number, number];
  count: number;
}

export interface WeightData {
  vertices: VertexWeights[];
  threshold: number;
  fallbackCount: number;
  trimmedCount: number;
}

export interface WeightReport {
  strategy: WeightStrategy;
  influencesPerBone: Record<string, number>;
  distribution: Record<string, { min: number; max: number; average: number }>;
  trimmed: number;
  fallbacks: number;
  unusedBones: string[];
  warnings: string[];
}

export interface ValidationIssue {
  code: string;
  message: string;
  detail?: string;
}

export interface ValidationReport {
  passed: boolean;
  checks: Record<string, boolean>;
  issues: ValidationIssue[];
}

export type OutputFormat = "glb" | "gltf";

export interface SkeletonBuildRequest {
  description: string;
  meshes: SkeletonMeshInput[];
  strategy?: WeightStrategy;
  outputFormat?: OutputFormat;
  weightThreshold?: number;
  maxBones?: number;
  sampleLimit?: number;
  /** 语义与几何冲突时是否允许继续，默认 false。 */
  acceptConflicts?: boolean;
  /** 已有骨架摘要；提供时进入补全模式。 */
  existingSkeleton?: ExistingSkeleton;
  /** 源 glTF/GLB；需要保持节点索引稳定时必须提供。 */
  sourceGltf?: SourceGltfInput;
  /** 是否要求保持节点索引稳定，默认 true。 */
  preserveNodeIndices?: boolean;
}

export interface SkeletonBuildReport {
  category: ModelCategory;
  topologySources: Record<string, ConstraintSource>;
  geometry: {
    sampledVertices: number;
    totalVertices: number;
    sampleRate: number;
    parts: number;
  };
  bindPose: {
    reused: boolean;
    reason?: string;
    boneCount: number;
  };
  weights: WeightReport;
  validation: ValidationReport;
  output: {
    format: OutputFormat;
    fileName?: string;
    size?: number;
    uri?: string;
  };
  /** 补全模式下的附加信息；从零构建时不包含。 */
  completion?: {
    gap: SkeletonGap;
    weightMerge: WeightMergeReport;
    nodeMapping?: NodeMappingReport;
    preservedNodeIndices: boolean;
    timings?: {
      intakeMs?: number;
      bindMergeMs?: number;
      weightMergeMs?: number;
    };
  };
}

export interface SkeletonBuildResult {
  glb?: Uint8Array;
  gltfJson?: string;
  bin?: Uint8Array;
  report: SkeletonBuildReport;
}

export interface TopologyPlannerInput {
  description: string;
  geometry: GeometryAnalysis;
}

/** 拓扑规划器：由 LLM 或可替换的规则实现。 */
export interface TopologyPlanner {
  plan(input: TopologyPlannerInput): Promise<TopologyPlan>;
}

export interface WeightAdapterInput {
  meshes: SkeletonMeshInput[];
  bindPose: BindPose;
  tree: SkeletonTree;
  threshold: number;
}

/** 权重适配器：几何距离、自动权重或 AI 预测共用同一契约。 */
export interface WeightAdapter {
  readonly strategy: WeightStrategy;
  compute(input: WeightAdapterInput): Promise<WeightData>;
}

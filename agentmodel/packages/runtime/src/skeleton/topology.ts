import OpenAI from "openai";
import type { LlmConfig } from "../types";
import type {
  BoneConstraints,
  BoneRole,
  GeometryAnalysis,
  ModelCategory,
  SkeletonTree,
  TopologyPlan,
  TopologyPlanner,
  TopologyPlannerInput,
} from "./types";
import { normalizeSkeletonTree } from "./tree";

/** LLM 必须遵循的拓扑输出结构；只含逻辑关系，不含任何变换。 */
export const TOPOLOGY_JSON_SCHEMA = {
  type: "object",
  required: ["category", "rootId", "bones", "minBones", "maxBones"],
  additionalProperties: false,
  properties: {
    category: { type: "string", enum: ["humanoid", "mechanical", "quadruped", "unknown"] },
    rootId: { type: "string", minLength: 1 },
    bones: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "name", "role", "parentId", "expectedFunction"],
        additionalProperties: false,
        properties: {
          id: { type: "string", minLength: 1 },
          name: { type: "string", minLength: 1 },
          role: {
            type: "string",
            enum: ["root", "hips", "spine", "head", "leftArm", "rightArm", "leftLeg", "rightLeg", "leftClavicle", "rightClavicle", "leftUpperArm", "rightUpperArm", "leftForearm", "rightForearm", "leftHand", "rightHand", "leftThigh", "rightThigh", "leftCalf", "rightCalf", "leftFoot", "rightFoot", "chest", "neck", "frontLeft", "frontRight", "hindLeft", "hindRight", "tailBase", "tailTip", "base", "joint", "end", "custom"],
          },
          parentId: { type: ["string", "null"] },
          expectedFunction: { type: "string" },
        },
      },
    },
    minBones: { type: "integer", minimum: 2 },
    maxBones: { type: "integer", maximum: 64 },
    warnings: { type: "array", items: { type: "string" } },
  },
} as const;

const HUMANOID_ROLES: Array<[string, string, BoneRole, string | null, string]> = [
  ["root", "Root", "root", null, "根骨，作为骨架层级入口"],
  ["hips", "Hips", "hips", "root", "骨盆，承载脊柱与双腿"],
  ["spine", "Spine", "spine", "hips", "脊柱，承载头部与双臂"],
  ["head", "Head", "head", "spine", "头部"],
  ["leftClavicle", "LeftClavicle", "leftClavicle", "spine", "左锁骨"],
  ["leftUpperArm", "LeftUpperArm", "leftUpperArm", "leftClavicle", "左上臂"],
  ["leftForearm", "LeftForearm", "leftForearm", "leftUpperArm", "左前臂"],
  ["leftHand", "LeftHand", "leftHand", "leftForearm", "左手"],
  ["rightClavicle", "RightClavicle", "rightClavicle", "spine", "右锁骨"],
  ["rightUpperArm", "RightUpperArm", "rightUpperArm", "rightClavicle", "右上臂"],
  ["rightForearm", "RightForearm", "rightForearm", "rightUpperArm", "右前臂"],
  ["rightHand", "RightHand", "rightHand", "rightForearm", "右手"],
  ["leftThigh", "LeftThigh", "leftThigh", "hips", "左大腿"],
  ["leftCalf", "LeftCalf", "leftCalf", "leftThigh", "左小腿"],
  ["leftFoot", "LeftFoot", "leftFoot", "leftCalf", "左脚"],
  ["rightThigh", "RightThigh", "rightThigh", "hips", "右大腿"],
  ["rightCalf", "RightCalf", "rightCalf", "rightThigh", "右小腿"],
  ["rightFoot", "RightFoot", "rightFoot", "rightCalf", "右脚"],
];

const MECHANICAL_ROLES: Array<[string, string, BoneRole, string | null, string]> = [
  ["base", "Base", "base", null, "机械臂基座"],
  ["joint-1", "Joint1", "joint", "base", "关节 1"],
  ["joint-2", "Joint2", "joint", "joint-1", "关节 2"],
  ["end", "EndEffector", "end", "joint-2", "末端执行器"],
];

const QUADRUPED_ROLES: Array<[string, string, BoneRole, string | null, string]> = [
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

/** 从描述或几何证据推断模型类别。 */
export function detectCategory(description: string, geometry: GeometryAnalysis): ModelCategory {
  const text = description.toLowerCase();
  const humanoidWords = /人形|人体|人物|human|humanoid|手臂|胳膊|腿|头|躯干/;
  const mechanicalWords = /机械臂|机械|连杆|转轴|基座|末端执行器|robot|manipulator/;
  const quadrupedWords = /猫|狗|四足|quadruped|尾巴|tail|前肢|后肢|四肢/;
  if (quadrupedWords.test(text) && !mechanicalWords.test(text)) return "quadruped";
  if (mechanicalWords.test(text) && !humanoidWords.test(text)) return "mechanical";
  if (humanoidWords.test(text) && !mechanicalWords.test(text)) return "humanoid";
  if (/机械臂|机械/.test(text)) return "mechanical";
  if (/人形|人体|人物/.test(text)) return "humanoid";

  const semanticParts = geometry.parts.filter((part) => part.source === "semantic").map((part) => part.kind);
  if (semanticParts.filter((kind) => kind === "head" || kind === "torso" || kind === "arm" || kind === "leg").length >= 3) {
    return "humanoid";
  }
  if (semanticParts.filter((kind) => kind === "link" || kind === "axis").length >= 2) return "mechanical";
  return "unknown";
}

/** 判断几何证据是否与描述类别明显冲突。 */
function detectConflict(category: ModelCategory, geometry: GeometryAnalysis): string[] {
  const humanoidEvidence = geometry.parts.filter((part) =>
    part.kind === "head" || part.kind === "torso" || part.kind === "arm" || part.kind === "leg",
  ).length;
  const mechanicalEvidence = geometry.parts.filter((part) => part.kind === "link" || part.kind === "axis").length;
  if (category === "humanoid" && mechanicalEvidence >= 2 && humanoidEvidence === 0) {
    return [`描述为人形，但几何仅识别出 ${mechanicalEvidence} 个连杆/转轴部件`];
  }
  if (category === "mechanical" && humanoidEvidence >= 3 && mechanicalEvidence === 0) {
    return [`描述为机械臂，但几何识别出 ${humanoidEvidence} 个头/躯干/四肢部件`];
  }
  if (category === "quadruped" && mechanicalEvidence >= 2 && humanoidEvidence === 0) {
    return [`描述为四足生物，但几何仅识别出 ${mechanicalEvidence} 个连杆/转轴部件`];
  }
  return [];
}

function treeForCategory(category: Exclude<ModelCategory, "unknown">, source: "semantic" | "geometry"): SkeletonTree {
  const rows = category === "humanoid"
    ? HUMANOID_ROLES
    : category === "quadruped"
      ? QUADRUPED_ROLES
      : MECHANICAL_ROLES;
  const bones: BoneConstraints[] = rows.map(([id, name, role, parentId, expectedFunction]) => ({
    id,
    name,
    role,
    parentId,
    expectedFunction,
    source,
  }));
  return {
    rootId: rows[0][0],
    bones,
    minBones: category === "mechanical" ? 3 : category === "humanoid" ? 15 : 4,
    maxBones: 64,
    warnings: source === "geometry" ? ["骨骼类别由几何证据推断，未从描述直接确认"] : [],
  };
}

function emptyTree(): SkeletonTree {
  return { rootId: "", bones: [], minBones: 2, maxBones: 64, warnings: [] };
}

/** 构造给 LLM 的系统提示，明确 schema 与几何证据。 */
export function buildTopologyPrompt(input: TopologyPlannerInput): string {
  const { description, geometry } = input;
  const evidence = {
    boundingBox: geometry.boundingBox,
    principalDirections: geometry.principalDirections,
    parts: geometry.parts.map((part) => ({ id: part.id, name: part.name, kind: part.kind, centroid: part.centroid })),
    sources: geometry.sources,
  };
  return [
    "你是骨骼拓扑规划器。只输出骨骼逻辑关系，禁止输出 position、rotation、scale 或任何坐标。",
    `用户描述：${description}`,
    `几何证据：${JSON.stringify(evidence)}`,
    `严格按以下 JSON Schema 输出：${JSON.stringify(TOPOLOGY_JSON_SCHEMA)}`,
  ].join("\n");
}

/** 规则拓扑规划器：用于无 LLM 环境与确定性回归测试。 */
export class RuleTopologyPlanner implements TopologyPlanner {
  async plan(input: TopologyPlannerInput): Promise<TopologyPlan> {
    const category = detectCategory(input.description, input.geometry);
    const conflicts = detectConflict(category, input.geometry);
    if (category === "unknown" || conflicts.length) {
      return {
        category,
        tree: emptyTree(),
        sources: {},
        conflicts: conflicts.length ? conflicts : ["无法从描述或几何证据确定骨骼类别"],
        message: conflicts.length ? "语义描述与几何证据冲突，需确认后再构建" : "无法识别描述",
      };
    }
    const source = /机械臂|机械|人形|人体|人物|手臂|腿|连杆|转轴/.test(input.description) ? "semantic" : "geometry";
    const tree = normalizeSkeletonTree(treeForCategory(category, source));
    const sources: TopologyPlan["sources"] = {};
    tree.bones.forEach((bone) => {
      sources[bone.id] = bone.source;
    });
    return {
      category,
      tree,
      sources,
      conflicts: [],
      message: `已按${category === "humanoid" ? "人形" : category === "quadruped" ? "四足生物" : "机械臂"}结构规划 ${tree.bones.length} 个骨骼`,
    };
  }
}

interface RawTopology {
  category?: ModelCategory;
  rootId?: string;
  bones?: Array<Partial<BoneConstraints>>;
  minBones?: number;
  maxBones?: number;
  warnings?: string[];
}

/** 清洗 LLM 输出：丢弃变换字段，补齐默认约束，拒绝非法角色。 */
function normalizeRawTopology(raw: RawTopology): SkeletonTree {
  const validRoles = new Set<BoneRole>([
    "root", "hips", "spine", "head", "leftArm", "rightArm", "leftLeg", "rightLeg",
    "chest", "neck", "frontLeft", "frontRight", "hindLeft", "hindRight", "tailBase", "tailTip",
    "base", "joint", "end", "custom",
  ]);
  const bones: BoneConstraints[] = (raw.bones ?? [])
    .filter((bone): bone is BoneConstraints =>
      typeof bone.id === "string" && typeof bone.name === "string" &&
      typeof bone.role === "string" && validRoles.has(bone.role as BoneRole) &&
      (bone.parentId === null || typeof bone.parentId === "string") &&
      typeof bone.expectedFunction === "string",
    )
    .map((bone) => ({
      id: bone.id,
      name: bone.name,
      role: bone.role,
      parentId: bone.parentId,
      expectedFunction: bone.expectedFunction,
      source: bone.source === "geometry" ? "geometry" : "semantic",
    }));
  return {
    rootId: typeof raw.rootId === "string" ? raw.rootId : bones[0]?.id ?? "",
    bones,
    minBones: typeof raw.minBones === "number" ? raw.minBones : 2,
    maxBones: typeof raw.maxBones === "number" ? Math.min(raw.maxBones, 64) : 64,
    warnings: Array.isArray(raw.warnings) ? raw.warnings.filter((item) => typeof item === "string") : [],
  };
}

/** LLM 拓扑规划器：结构化输出 + 几何冲突门禁。 */
export class LlmTopologyPlanner implements TopologyPlanner {
  private readonly client: OpenAI;

  constructor(private readonly config: LlmConfig) {
    this.client = new OpenAI({ apiKey: config.apiKey, baseURL: config.baseURL });
  }

  async plan(input: TopologyPlannerInput): Promise<TopologyPlan> {
    const category = detectCategory(input.description, input.geometry);
    const conflicts = detectConflict(category, input.geometry);
    if (category === "unknown" || conflicts.length) {
      return {
        category,
        tree: emptyTree(),
        sources: {},
        conflicts: conflicts.length ? conflicts : ["无法从描述或几何证据确定骨骼类别"],
        message: "拓扑规划前置检查未通过",
      };
    }

    const response = await this.client.chat.completions.create({
      model: this.config.model,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: buildTopologyPrompt(input) },
        { role: "user", content: `请输出 ${category} 骨骼拓扑 JSON。` },
      ],
    });
    const content = response.choices[0]?.message?.content ?? "";
    let raw: RawTopology;
    try {
      raw = JSON.parse(content) as RawTopology;
    } catch {
      return {
        category,
        tree: emptyTree(),
        sources: {},
        conflicts: ["LLM 未返回合法 JSON 拓扑"],
        message: "拓扑解析失败",
      };
    }
    let tree: SkeletonTree;
    try {
      tree = normalizeSkeletonTree(normalizeRawTopology(raw));
    } catch (error) {
      return {
        category,
        tree: emptyTree(),
        sources: {},
        conflicts: [error instanceof Error ? error.message : "LLM 返回的拓扑不合法"],
        message: "拓扑解析失败",
      };
    }
    const sources: TopologyPlan["sources"] = {};
    tree.bones.forEach((bone) => {
      sources[bone.id] = bone.source;
    });
    return { category, tree, sources, conflicts: [], message: "LLM 已生成骨骼拓扑" };
  }
}

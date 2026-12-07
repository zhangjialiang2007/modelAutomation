import fs from "node:fs";
import path from "node:path";
import { readProjectKindFromDir, type ProjectKind } from "./campus";
import {
  assertEquipmentFamilyId,
  familyContinueRules,
  familyDeriveSystemPrompt,
  resolveEquipmentFamily,
  type EquipmentFamilyId,
} from "./equipmentFamilies";

/** Same ids as BlenderPassId — duplicated here to avoid circular imports with blender.ts */
export type EquipmentPassId =
  | "blockout"
  | "structural-pass"
  | "form-refinement"
  | "material-pass";

/** Equipment uses the same internal SCULPT_PASS ids as building for gate compatibility. */
export type EquipmentStageId =
  | "primary-parts"
  | "mid-parts"
  | "detail-parts"
  | "material-pass";

export type EquipmentPartTier = "primary" | "mid" | "detail";

export type EquipmentPartItem = {
  id: string;
  tier: EquipmentPartTier;
  kind: string;
  present: boolean;
  required: boolean;
  note?: string;
};

export type EquipmentPartsDoc = {
  schema: "img2equipment.parts.v1";
  case?: string;
  family?: string;
  authority?: string;
  /** Exterior product only — never internals */
  exteriorOnly?: boolean;
  /** Do not model plant surroundings */
  excludeSurroundings?: boolean;
  primaryList: EquipmentPartItem[];
  midList: EquipmentPartItem[];
  detailList: EquipmentPartItem[];
  excludedSurroundings?: string[];
  excludedInternals?: string[];
  updatedAt: string;
};

export const EQUIPMENT_MODE_REL = path.join("reviews", "equipment-mode.json");
export const EQUIPMENT_PARTS_REL = path.join("reviews", "equipment-parts.json");
export const EQUIPMENT_PARTS_SCHEMA = "img2equipment.parts.v1" as const;

/** Map equipment-facing stage names ↔ Blender SCULPT_PASS. */
export const EQUIPMENT_STAGE_TO_PASS: Record<EquipmentStageId, EquipmentPassId> = {
  "primary-parts": "blockout",
  "mid-parts": "structural-pass",
  "detail-parts": "form-refinement",
  "material-pass": "material-pass",
};

export const PASS_TO_EQUIPMENT_STAGE: Record<EquipmentPassId, EquipmentStageId> = {
  blockout: "primary-parts",
  "structural-pass": "mid-parts",
  "form-refinement": "detail-parts",
  "material-pass": "material-pass",
};

export const EQUIPMENT_STAGE_LABEL: Record<EquipmentStageId, string> = {
  "primary-parts": "主体零件",
  "mid-parts": "中部零件",
  "detail-parts": "细部零件",
  "material-pass": "材质",
};

export function isEquipmentKind(kind: ProjectKind | string | null | undefined): boolean {
  return String(kind || "").trim().toLowerCase() === "equipment";
}

export function isEquipmentCase(dir: string): boolean {
  if (isEquipmentKind(readProjectKindFromDir(dir))) return true;
  const full = path.join(dir, EQUIPMENT_MODE_REL);
  if (!fs.existsSync(full)) return false;
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as { enabled?: boolean };
    return raw.enabled === true;
  } catch {
    return false;
  }
}

export function readEquipmentFamilyFromDir(dir: string): EquipmentFamilyId {
  const modeFull = path.join(dir, EQUIPMENT_MODE_REL);
  if (fs.existsSync(modeFull)) {
    try {
      const raw = JSON.parse(fs.readFileSync(modeFull, "utf8")) as {
        family?: string;
      };
      if (raw.family) return assertEquipmentFamilyId(raw.family);
    } catch {
      /* fall through */
    }
  }
  const parts = readEquipmentPartsFromDir(dir);
  if (parts?.family) return assertEquipmentFamilyId(parts.family);
  return "generic";
}

export function writeEquipmentModeToDir(
  dir: string,
  opts?: { family?: string; enabled?: boolean },
): void {
  fs.mkdirSync(path.join(dir, "reviews"), { recursive: true });
  const family = assertEquipmentFamilyId(opts?.family || "generic");
  const pack = resolveEquipmentFamily(family);
  const doc = {
    schema: "img2equipment.mode.v1",
    enabled: opts?.enabled !== false,
    family,
    familyLabel: pack.label,
    exteriorOnly: true,
    excludeSurroundings: true,
    stages: [
      { id: "primary-parts", pass: "blockout", label: "主体零件" },
      { id: "mid-parts", pass: "structural-pass", label: "中部零件" },
      { id: "detail-parts", pass: "form-refinement", label: "细部零件" },
      { id: "material-pass", pass: "material-pass", label: "材质" },
    ],
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(
    path.join(dir, EQUIPMENT_MODE_REL),
    `${JSON.stringify(doc, null, 2)}\n`,
    "utf8",
  );
}

export function emptyEquipmentPartsDoc(
  caseName?: string,
  familyRaw?: string,
): EquipmentPartsDoc {
  const family = assertEquipmentFamilyId(familyRaw || "generic");
  // Keep lists empty so derive_img2equipment_parts still runs (evidence-first).
  return {
    schema: EQUIPMENT_PARTS_SCHEMA,
    case: caseName,
    family,
    authority: "pending-derive",
    exteriorOnly: true,
    excludeSurroundings: true,
    primaryList: [],
    midList: [],
    detailList: [],
    excludedSurroundings: [
      "pipe-rack uprights",
      "scaffold poles",
      "plant steel beams",
      "distant piping",
      "cable trays",
      "handrails",
    ],
    excludedInternals: ["impeller", "cutaway", "internal shaft"],
    updatedAt: new Date().toISOString(),
  };
}

export function readEquipmentPartsFromDir(dir: string): EquipmentPartsDoc | null {
  const full = path.join(dir, EQUIPMENT_PARTS_REL);
  if (!fs.existsSync(full)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as Partial<EquipmentPartsDoc>;
    if (raw.schema !== EQUIPMENT_PARTS_SCHEMA) return null;
    return {
      schema: EQUIPMENT_PARTS_SCHEMA,
      case: raw.case,
      family: raw.family || "generic",
      authority: raw.authority,
      exteriorOnly: raw.exteriorOnly !== false,
      excludeSurroundings: raw.excludeSurroundings !== false,
      primaryList: Array.isArray(raw.primaryList) ? raw.primaryList : [],
      midList: Array.isArray(raw.midList) ? raw.midList : [],
      detailList: Array.isArray(raw.detailList) ? raw.detailList : [],
      excludedSurroundings: Array.isArray(raw.excludedSurroundings)
        ? raw.excludedSurroundings.map(String)
        : undefined,
      excludedInternals: Array.isArray(raw.excludedInternals)
        ? raw.excludedInternals.map(String)
        : undefined,
      updatedAt: raw.updatedAt || new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function writeEquipmentPartsToDir(
  dir: string,
  doc: EquipmentPartsDoc,
): void {
  fs.mkdirSync(path.join(dir, "reviews"), { recursive: true });
  const out: EquipmentPartsDoc = {
    ...doc,
    schema: EQUIPMENT_PARTS_SCHEMA,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(
    path.join(dir, EQUIPMENT_PARTS_REL),
    `${JSON.stringify(out, null, 2)}\n`,
    "utf8",
  );
}

/** Normalize agent-facing SCULPT_PASS aliases for equipment. */
export function normalizeEquipmentSculptPassAlias(
  raw: string,
): EquipmentPassId | null {
  const n = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/_/g, "-");
  if (
    n === "primary-parts" ||
    n === "primary" ||
    n === "main-parts" ||
    n === "主体" ||
    n === "主体零件"
  ) {
    return "blockout";
  }
  if (
    n === "mid-parts" ||
    n === "middle-parts" ||
    n === "secondary-parts" ||
    n === "中部" ||
    n === "中部零件"
  ) {
    return "structural-pass";
  }
  if (
    n === "detail-parts" ||
    n === "details" ||
    n === "fine-parts" ||
    n === "细部" ||
    n === "细部零件"
  ) {
    return "form-refinement";
  }
  if (n === "material-pass" || n === "material" || n === "材质") {
    return "material-pass";
  }
  return null;
}

export function equipmentStageLabelForPass(
  pass: EquipmentPassId | string | null | undefined,
): string {
  const p = String(pass || "blockout") as EquipmentPassId;
  const stage = PASS_TO_EQUIPMENT_STAGE[p] || "primary-parts";
  return EQUIPMENT_STAGE_LABEL[stage];
}

export function equipmentPipelineStagesLabel(): string {
  return "主体零件→中部零件→细部零件→材质";
}

export function equipmentContinuePromptBlock(
  caseName: string,
  familyRaw?: string | null,
): string {
  const family = familyRaw || "generic";
  return [
    `【设备模式·通用】case=${caseName}`,
    ...familyContinueRules(family),
    "四阶段：主体零件(blockout) → 中部零件(structural-pass) → 细部零件(form-refinement) → 材质(material-pass)。",
    "命名：mass-* 主体；cue-* 中部；detail-* 细部。禁止建筑 tower/podium/facade/floor。",
    "必须 load_skill(img2equipment)。",
    `零件清单（本案真源）：${EQUIPMENT_PARTS_REL} ← derive_img2equipment_parts 按参考图填写。`,
  ].join("\n");
}

export function equipmentMandatorySteps(opts: {
  hint: string;
  hasPartsManifest: boolean;
  blockoutTodo: boolean;
  needsStructuralWork: boolean;
  formTodo: boolean;
  materialTodo: boolean;
  needsStageReview: boolean;
  family?: string | null;
}): {
  autoPipeline: boolean;
  mustWriteScript: boolean;
  forbidden: string[];
  steps: string[];
  hint: string;
} {
  const pack = resolveEquipmentFamily(opts.family || "generic");
  return {
    autoPipeline: true,
    mustWriteScript:
      opts.blockoutTodo ||
      opts.needsStructuralWork ||
      opts.formTodo ||
      opts.materialTodo ||
      opts.needsStageReview,
    forbidden: [
      "load_skill(img2thingjs) / write createThingModel.js",
      "套用建筑 mass-tower / podium / facade / floor",
      "周边无关构件：管廊立柱/脚手架/细杆/厂房钢梁/构架/远处管线/桥架",
      "内部结构：叶轮/剖视/内部轴系/cutaway",
      "按品类模板发明参考图没有的零件",
      "用深色盒子冒充功能件",
      "一次写完四档却仍是单盒 stub",
      "reference.png 直链当贴图",
      "只改 SCULPT_PASS 不改零件几何",
      "跳档：主体未定就堆细部",
      "硬门禁过后跳过 review_img2blender_stage",
    ],
    steps: [
      "load_skill(img2equipment)",
      `通用设备外观 · 品类提示=${pack.id}（软）`,
      "continue_img2blender_case → 看 Todo",
      opts.hasPartsManifest
        ? "零件清单已有（按清单 required 做，不套模板）→ write scripts/build_scene.py"
        : "主体过关后 derive_img2equipment_parts（看图列零件）→ reviews/equipment-parts.json",
      "① 主体：参考图主外壳/底座外包络；禁止周边杆件",
      "② 中部：清单 required 功能件；图上没有的不发明",
      "③ 细部：清单/图上可见的外观细部",
      "④ 材质：分区挂图；禁止 facade/floor",
      "每档 review_img2blender_stage 放行后再进下一档",
    ],
    hint: opts.hint,
  };
}

function asPartList(
  raw: unknown,
  tier: EquipmentPartTier,
): EquipmentPartItem[] {
  if (!Array.isArray(raw)) return [];
  const out: EquipmentPartItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const id = String(o.id || "").trim();
    if (!id) continue;
    out.push({
      id,
      tier,
      kind: String(o.kind || "part").trim() || "part",
      present: o.present !== false,
      // Evidence-first: only explicit true counts as required for gates
      required: o.required === true,
      note: o.note != null ? String(o.note) : undefined,
    });
  }
  return out.slice(0, 40);
}

function stripForbiddenDerivedParts(
  list: EquipmentPartItem[],
): EquipmentPartItem[] {
  return list.filter((p) => {
    const id = p.id || "";
    if (/scaffold|pipe[-_]?rack|strut|stanchion|catwalk|cable[-_]?tray|handrail|girder|thin[-_]?pole/i.test(id)) {
      return false;
    }
    if (/impeller|cutaway|internal|guts/i.test(id)) return false;
    return true;
  });
}

export async function deriveEquipmentPartsWithLlm(params: {
  caseName: string;
  imageDataUrls: Array<{ name: string; url: string }>;
  llm: {
    model: string;
    apiKey?: string;
    baseURL?: string;
  };
  OpenAI: typeof import("openai").default;
  /** Hint from reviews/equipment-mode.json */
  familyHint?: string | null;
}): Promise<EquipmentPartsDoc> {
  const client = new params.OpenAI({
    apiKey: params.llm.apiKey || process.env.OPENAI_API_KEY || "sk-local",
    baseURL: params.llm.baseURL || process.env.OPENAI_BASE_URL,
  });
  const labels = params.imageDataUrls.map((im) => im.name).join("+") || "reference";
  const familyHint = params.familyHint || "generic";
  const content: import("openai").OpenAI.Chat.ChatCompletionContentPart[] = [
    {
      type: "text",
      text: [
        `Case: ${params.caseName}`,
        `Soft family hint (optional): ${familyHint}`,
        "Evidence-first: list ONLY clearly visible MAIN equipment exterior parts.",
        "required=true only when clearly visible — do not invent from templates.",
        "List excludedSurroundings + excludedInternals explicitly.",
        "Images:",
        ...params.imageDataUrls.map((im, i) => `${i + 1}. ${im.name}`),
      ].join("\n"),
    },
    ...params.imageDataUrls.map(
      (im): import("openai").OpenAI.Chat.ChatCompletionContentPart => ({
        type: "image_url",
        image_url: { url: im.url, detail: "high" },
      }),
    ),
  ];
  const resp = await client.chat.completions.create({
    model: params.llm.model,
    temperature: 0.1,
    messages: [
      { role: "system", content: familyDeriveSystemPrompt(familyHint) },
      { role: "user", content },
    ],
  });
  const text = resp.choices[0]?.message?.content?.trim() || "";
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    throw new Error(`设备零件 derive 非 JSON：${text.slice(0, 400)}`);
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
  } catch {
    throw new Error(`设备零件 derive JSON 解析失败：${text.slice(0, 400)}`);
  }
  const family = assertEquipmentFamilyId(
    String(parsed.family || familyHint || "generic"),
  );
  return {
    schema: EQUIPMENT_PARTS_SCHEMA,
    case: params.caseName,
    family,
    authority: String(parsed.authority || `evidence:${labels}`),
    exteriorOnly: true,
    excludeSurroundings: true,
    primaryList: stripForbiddenDerivedParts(
      asPartList(parsed.primaryList, "primary"),
    ),
    midList: stripForbiddenDerivedParts(asPartList(parsed.midList, "mid")),
    detailList: stripForbiddenDerivedParts(
      asPartList(parsed.detailList, "detail"),
    ),
    excludedSurroundings: Array.isArray(parsed.excludedSurroundings)
      ? parsed.excludedSurroundings.map(String).slice(0, 12)
      : [
          "pipe-rack poles",
          "scaffold",
          "plant steel beams",
          "distant piping",
        ],
    excludedInternals: Array.isArray(parsed.excludedInternals)
      ? parsed.excludedInternals.map(String).slice(0, 8)
      : ["impeller", "cutaway", "internal shaft"],
    updatedAt: new Date().toISOString(),
  };
}

export function equipmentStageReviewSystemPrompt(
  stage: "blockout" | "structural" | "form" | "material" | string,
  familyRaw?: string | null,
): string {
  const pack = resolveEquipmentFamily(familyRaw || "generic");
  const common =
    " Output JSON only. Evidence-first exterior of MAIN equipment. FAIL if scaffold/pipe-rack poles/steel beams/frames dominate. Never invent missing optional parts. Never require internals (impeller/cutaway). Never demand building void-band or facade rules. Soft family hint only.";
  if (stage === "blockout") {
    return `You are a primary-parts reviewer (family hint=${pack.id}). ${pack.reviewHints.primary}${common}`;
  }
  if (stage === "structural") {
    return `You are a mid-parts reviewer (family hint=${pack.id}). ${pack.reviewHints.mid}${common}`;
  }
  if (stage === "form") {
    return `You are a detail-parts reviewer (family hint=${pack.id}). ${pack.reviewHints.detail}${common}`;
  }
  return `You are a material-stage reviewer (family hint=${pack.id}). ${pack.reviewHints.material}${common}`;
}

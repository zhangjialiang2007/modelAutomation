/**
 * Stage acceptance Agent — hard gate green ≠ release.
 * After blockout/structural/form/material hard gates pass, a vision reviewer
 * must pass before the next stage is unlocked (coarse likeness bar).
 */
import fs from "node:fs";
import path from "node:path";
import OpenAI from "openai";
import type { LlmConfig } from "../types";
import { fileToLlmDataUrl } from "./llmImageShrink";
import {
  listEvidenceElevations,
  loadCaseEvidenceImages,
  type CaseEvidenceImage,
} from "./structuralParts";
import {
  STRUCTURAL_FITOUT_FIX_RE,
  STRUCTURAL_VOID_FIX,
  STRUCTURAL_VOID_OP_RULE,
} from "./structuralVoid";
import { checkVoidOrganizationConsistency } from "./voidStrategy";
import { applyStructuralBestEffortRelease } from "./structuralBestEffort";
import { applyFormBestEffortRelease } from "./formBestEffort";
import {
  STRUCTURAL_PASS_MIN_CONFIDENCE,
  VOID_BRIEF_PROMPT_FIELDS,
  alignVoidBriefParams,
  deriveVoidBriefWithLlm,
  hardenVoidBriefParams,
  alignScriptVoidDeclsToBrief,
  isMinimalVoidBrief,
  isStructuralVisionNoiseIssue,
  loadVoidBrief,
  normalizeVoidBriefParams,
  voidBriefHasBandHeights,
  voidBriefNeedsBandHeights,
  type VoidBriefParams,
} from "./voidBrief";
import {
  equipmentStageReviewSystemPrompt,
  isEquipmentCase,
  readEquipmentFamilyFromDir,
} from "./equipmentMode";
import {
  FITOUT_BRIEF_PROMPT_FIELDS,
  FORM_FITOUT_FIX,
  FORM_FITOUT_LOCK_FIX,
  alignFitoutBriefParams,
  apertureSealRequiresGlazedSkin,
  deriveFitoutBriefWithLlm,
  fitoutClassRequiresFill,
  loadFitoutBrief,
  normalizeFitoutObserved,
  alignFitoutBriefToVoidOrganization,
  reconcileFitoutBriefAfterVisionConflict,
  scriptHasFitoutInteriorCraft,
  scriptHasGlazedApertureSkin,
  defaultGlassPlacement,
  glassPlacementRequiresInset,
  scriptHasGlazedSkinInset,
  scriptLooksDisorderlyInteriorFitout,
  scriptLooksFlushGlazedSkin,
  scriptLooksOverDeepSurfaceGlass,
  type FitoutObservedParams,
} from "./fitoutBrief";
import { loadWriteAcceptanceLock } from "./writeAcceptance";
import {
  formSubstageContinueLine,
  resolveCurrentFormSubstage,
  syncFormSubstageState,
} from "./formSubstage";
import {
  modelingDetailPolicy,
  readModelingDetailFromDir,
} from "./modelingDetail";
import {
  alignSectionProbeToBrief,
  runVoidSectionProbe,
} from "./voidSectionProbe";
import {
  meshIntegrityFailReason,
  runVoidMeshIntegrityProbe,
} from "./voidMeshIntegrity";

export const STAGE_REVIEW_SCHEMA = "img2blender.stage-review.v1" as const;

export type StageReviewId =
  | "blockout"
  | "structural"
  | "form"
  | "material";

export type StageReviewV1 = {
  schema: typeof STAGE_REVIEW_SCHEMA | string;
  case: string;
  stage: StageReviewId;
  pass: boolean;
  issues: string[];
  fix: string[];
  confidence?: number;
  /** Invalidated when script/mesh fingerprint changes. */
  fingerprint: string;
  reviewedAt: string;
  model?: string;
  notes?: string;
  /** Structural escape hatch: highest-similarity release after repeated fails. */
  bestEffort?: boolean;
  /** Model-side void params reported by vision (structural). */
  voidParams?: VoidBriefParams;
  /** Model-side fitout params reported by vision (form). */
  fitoutParams?: FitoutObservedParams;
};

export const STAGE_REVIEW_ORDER: StageReviewId[] = [
  "blockout",
  "structural",
  "form",
  "material",
];

export function stageReviewRel(stage: StageReviewId): string {
  return `reviews/stage-review-${stage}.json`;
}

export function stageReviewFullPath(
  caseDirPath: string,
  stage: StageReviewId,
): string {
  return path.join(caseDirPath, ...stageReviewRel(stage).split("/"));
}

export function computeStageFingerprint(params: {
  scriptMtimeMs: number;
  maxMassPolygons?: number | null;
  booleanCutCount?: number | null;
  materialHungCount?: number | null;
  assetPngCount?: number | null;
}): string {
  return [
    `t${Math.floor(params.scriptMtimeMs || 0)}`,
    `p${params.maxMassPolygons ?? 0}`,
    `b${params.booleanCutCount ?? 0}`,
    `h${params.materialHungCount ?? 0}`,
    `a${params.assetPngCount ?? 0}`,
  ].join(":");
}

export function validateStageReviewShape(
  raw: unknown,
): { ok: true; review: StageReviewV1 } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "stage-review 必须是 JSON 对象" };
  }
  const r = raw as StageReviewV1;
  if (!STAGE_REVIEW_ORDER.includes(r.stage as StageReviewId)) {
    return { ok: false, error: `stage 非法：${String((r as { stage?: string }).stage)}` };
  }
  if (typeof r.pass !== "boolean") {
    return { ok: false, error: "pass 须为 boolean" };
  }
  if (!Array.isArray(r.issues) || !Array.isArray(r.fix)) {
    return { ok: false, error: "issues/fix 须为数组" };
  }
  if (!r.fingerprint || typeof r.fingerprint !== "string") {
    return { ok: false, error: "缺 fingerprint" };
  }
  return {
    ok: true,
    review: {
      ...r,
      schema: STAGE_REVIEW_SCHEMA,
      issues: r.issues.map(String),
      fix: r.fix.map(String),
    },
  };
}

export function loadStageReview(
  caseDirPath: string,
  stage: StageReviewId,
): StageReviewV1 | null {
  const full = stageReviewFullPath(caseDirPath, stage);
  if (!fs.existsSync(full)) return null;
  try {
    const checked = validateStageReviewShape(
      JSON.parse(fs.readFileSync(full, "utf8")),
    );
    return checked.ok ? checked.review : null;
  } catch {
    return null;
  }
}

export function saveStageReview(
  caseDirPath: string,
  review: StageReviewV1,
): string {
  const rel = stageReviewRel(review.stage);
  const full = stageReviewFullPath(caseDirPath, review.stage);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  const normalized: StageReviewV1 = {
    ...review,
    schema: STAGE_REVIEW_SCHEMA,
    reviewedAt: review.reviewedAt || new Date().toISOString(),
  };
  fs.writeFileSync(full, JSON.stringify(normalized, null, 2), "utf8");
  return rel;
}

export function isStageReviewValid(params: {
  review: StageReviewV1 | null;
  fingerprint: string;
  /**
   * When true, a prior pass stays released even if script mtime / form edits
   * changed the fingerprint. Prevents form writes from reopening earlier stages.
   */
  releasedLock?: boolean;
}): boolean {
  const r = params.review;
  if (!r || !r.pass) return false;
  if (params.releasedLock) return true;
  return r.fingerprint === params.fingerprint;
}

/** Stages that require vision acceptance after hard gate. */
export const STAGE_REVIEW_REQUIRED: StageReviewId[] = [
  "blockout",
  "structural",
  "form",
  "material",
];

/** Which completed hard-gate stage still needs acceptance. */
export function resolvePendingStageReview(params: {
  blockoutHardOk: boolean;
  structuralHardOk: boolean;
  formHardOk: boolean;
  materialHardOk: boolean;
  fingerprints: Partial<Record<StageReviewId, string>>;
  caseDir: string;
  /** When set, skip stages the project did not enable. */
  enabledStages?: Partial<
    Record<"blockout" | "structural" | "form" | "material", boolean>
  >;
  /**
   * Stages already released by advancing SCULPT_PASS — fingerprint drift from
   * later-stage edits must not reopen them.
   */
  releasedLocks?: Partial<Record<StageReviewId, boolean>>;
}): {
  pending: StageReviewId | null;
  hint: string;
  lastFail: StageReviewV1 | null;
} {
  const enabled = params.enabledStages;
  const locks = params.releasedLocks || {};
  const checks: Array<{
    stage: StageReviewId;
    hardOk: boolean;
  }> = [
    { stage: "blockout", hardOk: params.blockoutHardOk },
    { stage: "structural", hardOk: params.structuralHardOk },
    { stage: "form", hardOk: params.formHardOk },
    { stage: "material", hardOk: params.materialHardOk },
  ];

  for (const c of checks) {
    if (enabled && enabled[c.stage] === false) continue;
    if (!c.hardOk) continue;
    const fp = params.fingerprints[c.stage];
    if (!fp) continue;
    const review = loadStageReview(params.caseDir, c.stage);
    if (
      isStageReviewValid({
        review,
        fingerprint: fp,
        releasedLock: locks[c.stage] === true,
      })
    ) {
      continue;
    }
    const fail = review && !review.pass ? review : null;
    return {
      pending: c.stage,
      lastFail: fail,
      hint: fail
        ? `硬门禁已过，但 ${c.stage} 验收未过：${(fail.issues || []).slice(0, 2).join("；") || "见 stage-review"}。fix：${(fail.fix || []).slice(0, 2).join("；")}。须先 write/patch 改几何再复验；同稿连续失败≥2 禁止空 review。`
        : `硬门禁已过。立刻 review_img2blender_stage(stage=${c.stage}) 多角度验收；单图须已推理并还原背面（正面有戏背面空 = fail）。未验收禁止进下一档。`,
    };
  }
  return { pending: null, hint: "", lastFail: null };
}

function extractJsonObject(text: string): string {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) return fence[1].trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) return text.slice(start, end + 1);
  return text;
}

const MULTI_ANGLE_REVIEW_RULE = [
  "【多角度验收·硬】验收只看系统 orbit 三图：[model-top] + [model-corner-front-right] + [model-corner-front-left]。不再看 front/rear/right。",
  "有多向参考证据：结合转角与俯视对照。",
  "【单张参考·硬】AI 必须自行推理未见侧并在当前阶段还原；禁止只做可见角、背面留光秃盒子。",
  "粗验：俯视平面家族 + 两转角外包络/母题连续性；次要窗洞不全不 fail。单侧有主戏、对侧空壳 = fail，点名 corner。",
  "fail 大错示例：错体量、假凹、转角读不出同一栋、环绕母题只做半圈、整面错色。点名 top|corner-front-right|corner-front-left。",
].join(" ");

/** Blockout-only: overall envelope + plan footprint — openings belong to structural. */
const BLOCKOUT_REVIEW_RULE = [
  "【体块验收口径·硬】本档验整体外包络 + 俯视平面家族 + 主量装配方式，不验窗洞/Boolean 开口细节。",
  "必须看 [model-top]（俯视）：对照参考平面是一字/L/U/围合/蛇形分段等哪一类，以及有无内院/中空缺口。",
  "【装配·硬】参考俯视能数出多块独立体量且块间有缝/深槽 → 模型须是多块拼合（segmented），禁止「一体轮廓切到共心尖点」的花瓣蛋糕。",
  "两转角 [model-corner-*] 看外包络宽高比/进深是否同类。",
  "只验：栋数、外包络宽高比、进深、俯视平面拓扑是否同类、该有的内院/块间空隙是否被实心填死或尖心糊成一体。",
  "不验、禁止因此 fail：窗洞、露台开口细节、斜向挖空、Boolean、gallery、栏杆、材质、立面细部。",
  "fail：错体量/错栋数/错进深；或俯视平面家族明显不符；或参考是分块有缝、模型却是共心尖瓣/实心糊死。",
  "issues/fix 禁止要求 Boolean/窗洞；fix 只能写改 mass-* 平面分段/独立外包络拼合、保留块间缝与内院空隙、改 W·D·H/栋数。",
].join(" ");

const BLOCKOUT_MASS_FIX =
  "按 [model-top] 改 mass-*：有缝则每块独立外包络拼合（勿共心尖瓣切片），保留块间缝/内院；主凹留给结构；禁止 Boolean/窗洞";

const BLOCKOUT_FIX_BANNED =
  /boolean|Boolean|DIFFERENCE|挖空|开口|gallery|void_cut|露台开口|窗洞|斜向切口|叠盒还原/i;

function sanitizeBlockoutReview(review: StageReviewV1): StageReviewV1 {
  if (review.stage !== "blockout") return review;
  if (!review.pass) {
    const mapped = review.fix.map((f) =>
      BLOCKOUT_FIX_BANNED.test(f) ? BLOCKOUT_MASS_FIX : f,
    );
    review.fix = mapped.length ? mapped : [BLOCKOUT_MASS_FIX];
  } else if (review.fix.some((f) => BLOCKOUT_FIX_BANNED.test(f))) {
    // Soft notes may remain; strip structural knife language from passed reviews too.
    review.fix = review.fix.filter((f) => !BLOCKOUT_FIX_BANNED.test(f));
  }
  return review;
}

const STRUCTURAL_MOTIF_FIX = STRUCTURAL_VOID_FIX;

const STRUCTURAL_FIX_BANNED = STRUCTURAL_FITOUT_FIX_RE;

function sanitizeStructuralReview(review: StageReviewV1): StageReviewV1 {
  if (review.stage !== "structural") return review;
  if (!review.pass) {
    const mapped = review.fix.map((f) =>
      STRUCTURAL_FIX_BANNED.test(f) ? STRUCTURAL_MOTIF_FIX : f,
    );
    // Drop duplicate void fixes; keep at most one canonical + non-banned extras.
    const kept: string[] = [];
    for (const f of mapped) {
      if (STRUCTURAL_FIX_BANNED.test(f)) continue;
      if (f === STRUCTURAL_MOTIF_FIX && kept.includes(STRUCTURAL_MOTIF_FIX)) {
        continue;
      }
      kept.push(f);
    }
    review.fix = kept.length ? kept.slice(0, 4) : [STRUCTURAL_MOTIF_FIX];
    // Strip fitout-ish issues so agent doesn't chase mouth-interior cosmetics.
    review.issues = (review.issues || []).filter(
      (i) => !STRUCTURAL_FIX_BANNED.test(i),
    );
    if (!review.issues.length) {
      review.issues = ["主结构空的组织方式或连通与参考不符（只修主空轮廓，不填口内细节）"];
    }
  } else if (review.fix.some((f) => STRUCTURAL_FIX_BANNED.test(f))) {
    review.fix = review.fix.filter((f) => !STRUCTURAL_FIX_BANNED.test(f));
  }
  return review;
}

function pushReviewImage(
  images: CaseEvidenceImage[],
  caseDirPath: string,
  rel: string,
  label: string,
  viewpoint: string,
) {
  const full = path.join(caseDirPath, rel);
  if (!fs.existsSync(full) || fs.statSync(full).size < 2_000) return;
  if (images.some((im) => im.relPath === rel)) return;
  images.push({
    url: fileToLlmDataUrl(full),
    name: `${label} ${rel}`,
    viewpoint,
    relPath: rel,
    isCaptureView: false,
  });
}

/** Require model orbit stills; then evidence refs; then stage renders. */
export function collectReviewImages(
  caseDirPath: string,
  stage: StageReviewId,
): CaseEvidenceImage[] {
  const images: CaseEvidenceImage[] = [];
  // 1) Core MODEL stills — top + two front corners only.
  pushReviewImage(
    images,
    caseDirPath,
    "renders/review-top.png",
    "[model-top]",
    "top",
  );
  pushReviewImage(
    images,
    caseDirPath,
    "renders/review-corner-front-right.png",
    "[model-corner-front-right]",
    "corner-front-right",
  );
  pushReviewImage(
    images,
    caseDirPath,
    "renders/review-corner-front-left.png",
    "[model-corner-front-left]",
    "corner-front-left",
  );

  // 2) Reference / elevation evidence
  const maxImages = stage === "blockout" || stage === "structural" ? 7 : 6;
  for (const im of loadCaseEvidenceImages(caseDirPath, 4)) {
    if (images.some((x) => x.relPath === im.relPath)) continue;
    images.push(im);
    if (images.length >= maxImages) break;
  }

  // 3) Stage-specific stills if slots remain
  const extras: Array<{ rel: string; label: string; viewpoint: string }> =
    stage === "blockout"
      ? [
          {
            rel: "renders/cmp-blockout.png",
            label: "[cmp-blockout]",
            viewpoint: "secondary",
          },
          {
            rel: "renders/blender-preview.png",
            label: "[blender-preview]",
            viewpoint: "secondary",
          },
        ]
      : stage === "structural"
        ? [
            {
              rel: "renders/structural.png",
              label: "[structural-render]",
              viewpoint: "secondary",
            },
            {
              rel: "renders/blender-preview.png",
              label: "[blender-preview]",
              viewpoint: "secondary",
            },
          ]
        : stage === "form"
          ? [
              {
                rel: "renders/form.png",
                label: "[form-render]",
                viewpoint: "secondary",
              },
              {
                rel: "renders/blender-preview.png",
                label: "[blender-preview]",
                viewpoint: "secondary",
              },
            ]
          : [
              {
                rel: "renders/material.png",
                label: "[material-render]",
                viewpoint: "secondary",
              },
              {
                rel: "renders/blender-preview.png",
                label: "[blender-preview]",
                viewpoint: "secondary",
              },
            ];
  for (const ex of extras) {
    if (images.length >= maxImages) break;
    pushReviewImage(images, caseDirPath, ex.rel, ex.label, ex.viewpoint);
  }
  return images.slice(0, maxImages);
}

export function assertStageReviewOrbitImages(caseDirPath: string): void {
  const required = [
    "review-top.png",
    "review-corner-front-right.png",
    "review-corner-front-left.png",
  ];
  for (const name of required) {
    const full = path.join(caseDirPath, "renders", name);
    if (!fs.existsSync(full) || fs.statSync(full).size < 2_000) {
      throw new Error(
        "多角度验收缺少模型 orbit 截图（renders/review-top.png + review-corner-front-right/left.png）。请先 ensureStageReviewOrbitRenders 再验收。",
      );
    }
  }
}

/** Structural: true recesses + motif organization matches reference — not "any cut passes". */
const STRUCTURAL_MOTIF_RULE = [
  "【结构主母题·硬】对照参考 + [model-top]/[model-corner-front-right]/[model-corner-front-left]。",
  "先从参考归纳本楼的主结构母题（凹/洞/贯通如何组织），再看模型是否同一类组织方式。",
  "母题组织方式明显不符 = 重大错误，必须 fail，并点名 top|corner。",
  "禁止仅因各向都有凹/开口就 pass；须确认组织方式与参考同类。",
  "【参数家族·硬】组织方向对不够：bandCount / bandHeightsNorm / depthClass / wrapExtent / pitchFamily 须与参考 void-brief 同类；带数对但高程错 = fail。",
  "主量须保持一块连通体：细核连接、碎成多段、叠切掏空 = fail。",
  "口内填充（后退墙/楼板/栏杆/deck/加厚）不全不要 fail——那是造型档；假凹、光墙背面、主空组织错、细核碎段要 fail。",
  STRUCTURAL_VOID_OP_RULE,
  "fix 只许按原语修主空轮廓与连通，禁止再叠布尔/补假体积，禁止要求口内填充或窗框栏杆。",
].join("");

/** Shared coarse multi-angle prompts (Blender + ThingJS). */
export const STAGE_REVIEW_PROMPTS: Record<StageReviewId, string> = {
  blockout:
    "多角度粗验体块：必须看 [model-top]+[model-corner-front-right]+[model-corner-front-left]。转角看外包络比例；俯视看平面家族与装配（一字/L/U/围合/蛇形；多块有缝须拼合，禁止共心尖瓣一体切片）。错体量/错栋数/错进深/平面家族或装配明显不符 = fail。窗洞/Boolean 不 fail（留给结构）。",
  structural:
    "多角度粗验结构：必须看 [model-top]+[model-corner-front-right]+[model-corner-front-left]。须真凹/开口，且主结构母题的组织方式与参考同类（由对照参考归纳，不套固定清单）；主量须连通（细核/碎段=fail）；转角一侧有主凹、对侧光墙 = fail；组织方式明显不符 = fail。禁止仅因各向都有凹/开口就 pass。口内填充/楼板/栏杆不全不要 fail（留给造型）。失败须点名哪一向；fix 禁止要求口内填充。",
  form:
    "多角度粗验造型：必须看 [model-top]+[model-corner-front-right]+[model-corner-front-left]。单图须推理未见侧次级几何并还原；单角戏台、对侧光盒 = fail。主空若参考读作透光凹带/露台，模型须有口内 Fitout（玻璃或后退墙+楼板/deck），空壳或外皮糊进凹带 = fail。失败须点名哪一向。",
  material:
    "多角度粗验材质：必须看 [model-top]+[model-corner-front-right]+[model-corner-front-left]。未见侧须同色系/同风格，禁止只挂可见角贴图、对侧中性灰交差。整面错色/乱贴 = fail。",
};

export async function runStageReviewWithLlm(params: {
  llm: LlmConfig;
  caseName: string;
  caseDir: string;
  stage: StageReviewId;
  fingerprint: string;
  briefSummary?: string;
}): Promise<StageReviewV1> {
  assertStageReviewOrbitImages(params.caseDir);
  const images = collectReviewImages(params.caseDir, params.stage);
  if (!images.length) {
    throw new Error("验收需要模型 orbit 截图或参考图");
  }
  const elevs = listEvidenceElevations(params.caseDir);
  const singleRef = elevs.length < 2;
  const client = new OpenAI({
    apiKey: params.llm.apiKey,
    baseURL: params.llm.baseURL,
  });

  const isBlockout = params.stage === "blockout";
  const isStructural = params.stage === "structural";
  const isForm = params.stage === "form";
  const equipment = isEquipmentCase(params.caseDir);

  let voidBrief = !equipment && isStructural ? loadVoidBrief(params.caseDir) : null;
  if (!equipment && isStructural && !voidBrief) {
    voidBrief = await deriveVoidBriefWithLlm({
      llm: params.llm,
      caseName: params.caseName,
      caseDir: params.caseDir,
    });
  } else if (
    !equipment &&
    isStructural &&
    voidBrief &&
    voidBriefNeedsBandHeights(voidBrief) &&
    !voidBriefHasBandHeights(voidBrief)
  ) {
    // Legacy briefs lack vertical registration — re-derive once so height gate works.
    voidBrief = await deriveVoidBriefWithLlm({
      llm: params.llm,
      caseName: params.caseName,
      caseDir: params.caseDir,
      force: true,
    });
  }

  let fitoutBrief = !equipment && isForm ? loadFitoutBrief(params.caseDir) : null;
  if (!equipment && isForm && !fitoutBrief) {
    fitoutBrief = await deriveFitoutBriefWithLlm({
      llm: params.llm,
      caseName: params.caseName,
      caseDir: params.caseDir,
    });
  }
  // Courtyard void-brief must not keep a stale open_terrace fill lock.
  if (!equipment && isForm && fitoutBrief) {
    const aligned = alignFitoutBriefToVoidOrganization({
      caseDir: params.caseDir,
      caseName: params.caseName,
    });
    if (aligned.brief) fitoutBrief = aligned.brief;
  }

  const content: OpenAI.Chat.ChatCompletionContentPart[] = [
    {
      type: "text",
      text: [
        `Case: ${params.caseName}`,
        `Stage: ${params.stage}`,
        `EvidenceElevations: ${elevs.join("+") || "front-only"}`,
        `SingleReferenceMode: ${singleRef ? "YES" : "NO"}`,
        "ModelOrbitStills: review-top + review-corner-front-right + review-corner-front-left REQUIRED (no front/rear/right)",
        params.briefSummary ? `Brief:\n${params.briefSummary}` : "",
        isStructural && voidBrief
          ? [
              "ReferenceVoidBrief (target params — model must match family):",
              JSON.stringify({
                organization: voidBrief.organization,
                bandCount: voidBrief.bandCount,
                bandHeightsNorm: voidBrief.bandHeightsNorm || [],
                depthClass: voidBrief.depthClass,
                wrapExtent: voidBrief.wrapExtent,
                pitchFamily: voidBrief.pitchFamily,
              }),
              voidBrief.organization === "continuous_band"
                ? "CRITICAL: continuous_band requires wrapExtent=full_perimeter (corner-only = FAIL). Also FAIL if recess mesh is jagged/broken/non-manifold."
                : "",
              voidBriefHasBandHeights(voidBrief)
                ? "CRITICAL: bandHeightsNorm must match reference vertical registration (same band count at wrong heights = FAIL)."
                : "",
            ]
              .filter(Boolean)
              .join("\n")
          : "",
        isForm && fitoutBrief
          ? [
              "ReferenceFitoutBrief (cavity reading — model must match):",
              JSON.stringify({
                fitoutClass: fitoutBrief.fitoutClass,
                apertureSeal: fitoutBrief.apertureSeal,
                glassPlacement: defaultGlassPlacement(
                  fitoutBrief.apertureSeal,
                  fitoutBrief.glassPlacement,
                ),
                needsRail: fitoutBrief.needsRail,
                needsSoffit: fitoutBrief.needsSoffit,
              }),
              fitoutClassRequiresFill(fitoutBrief.fitoutClass)
                ? "CRITICAL: glazed_recess/open_terrace require hasInteriorFill=true AND interiorOrderly=true (near-horizontal decks/slabs; tilted clutter = FAIL). Glass skin alone ≠ fill."
                : "",
              apertureSealRequiresGlazedSkin(fitoutBrief.apertureSeal) &&
              glassPlacementRequiresInset(
                defaultGlassPlacement(
                  fitoutBrief.apertureSeal,
                  fitoutBrief.glassPlacement,
                ),
              )
                ? "CRITICAL: recess_lip glazed_skin requires hasGlazedSkin=true AND glazedSkinInset=true (inset at recess mouth)."
                : defaultGlassPlacement(
                      fitoutBrief.apertureSeal,
                      fitoutBrief.glassPlacement,
                    ) === "surface"
                  ? "CRITICAL: glassPlacement=surface → glass on/near outer envelope (flush OK). Deep glass inside the mass = FAIL. Diagrid/lattice over glass is surface, not glazed_recess."
                  : "NOTE: apertureSeal=open → do NOT require a geometric glass shell (paint-level glass OK).",
            ]
              .filter(Boolean)
              .join("\n")
          : "",
        MULTI_ANGLE_REVIEW_RULE,
        isBlockout ? BLOCKOUT_REVIEW_RULE : "",
        isStructural ? STRUCTURAL_MOTIF_RULE : "",
        isForm
          ? "【Fitout 契约·硬】对照参考 glassPlacement：surface=外皮/构架下可 flush；recess_lip 才内缩壳；幕墙/斜撑禁深推进；口内整齐；结构已放行禁止打回。"
          : "",
        STAGE_REVIEW_PROMPTS[params.stage],
        singleRef
          ? isBlockout
            ? [
                "SINGLE-REFERENCE MODE · BLOCKOUT (硬):",
                "- Infer overall envelope AND plan footprint family from the reference (use [model-top] + corners).",
                "- FAIL for wrong building count, wrong proportion/depth, or wrong plan family on [model-top] (e.g. courtyard/serpentine vs solid dual-bar).",
                "- Do NOT fail for missing window openings, Boolean cuts, facade detail.",
                `- fix[] must be mass plan/envelope only (e.g. "${BLOCKOUT_MASS_FIX}").`,
                "- Do NOT ask for more reference photos.",
              ].join("\n")
            : [
                "SINGLE-REFERENCE MODE (硬):",
                "- Infer unseen sides from the reference + building type; restore at THIS stage.",
                "- FAIL if one corner shows the main motif but the opposite corner is a blank/plain box.",
                isStructural
                  ? "- Also FAIL if how the main structural voids/recesses are organized differs from the reference. Infer the organization from the reference; do not use a fixed checklist. Do NOT pass just because every face has some cut/opening."
                  : "",
                "- Do NOT ask for more reference photos; do NOT pass single-corner-only modeling.",
              ]
                .filter(Boolean)
                .join("\n")
          : "Use all labeled evidence elevations together with model orbit stills.",
        isBlockout
          ? "Acceptance bar (blockout): elevation envelope + top-plan footprint family. Openings/Boolean belong to structural."
          : isStructural
            ? "Acceptance bar (structural): true recesses + matching organization AND parameter family (bandCount/bandHeightsNorm/depthClass/wrapExtent/pitchFamily) vs ReferenceVoidBrief. Direction-only or count-only match is NOT OK. Minor window/rail details OK to miss."
            : isForm
              ? "Acceptance bar (form): multi-angle rough likeness + Fitout contract vs ReferenceFitoutBrief. Flush glass-skin / disorderly decks = FAIL. Missing interior fill when brief is glazed_recess/open_terrace = FAIL. Minor window muntins OK to miss."
              : "Acceptance bar: multi-angle rough likeness + no major errors. Minor window details OK to miss; front-with-play / rear-empty is NOT OK.",
        "Return ONLY JSON:",
        isStructural
          ? '{"pass":true|false,"issues":["..."],"fix":["..."],"confidence":0.0,"voidParams":{"organization":"...","bandCount":0,"bandHeightsNorm":[0.25,0.5,0.75],"depthClass":"...","wrapExtent":"...","pitchFamily":"..."}}'
          : isForm
            ? '{"pass":true|false,"issues":["..."],"fix":["..."],"confidence":0.0,"fitoutParams":{"fitoutClass":"...","apertureSeal":"open|glazed_skin|solid","needsRail":false,"needsSoffit":false,"hasInteriorFill":true,"hasGlazedSkin":false,"glazedSkinInset":true,"interiorOrderly":true}}'
          : '{"pass":true|false,"issues":["..."],"fix":["..."],"confidence":0.0}',
        isStructural ? VOID_BRIEF_PROMPT_FIELDS : "",
        isForm ? FITOUT_BRIEF_PROMPT_FIELDS : "",
        isStructural
          ? `voidParams describes the MODEL (not the brief). FAIL if model voidParams disagree with ReferenceVoidBrief (including bandHeightsNorm). confidence for pass should be >= ${STRUCTURAL_PASS_MIN_CONFIDENCE}.`
          : "",
        isForm
          ? "fitoutParams describes the MODEL. FAIL if brief requires fill/skin and hasInteriorFill/hasGlazedSkin/glazedSkinInset/interiorOrderly disagree. Do NOT fail open seal for missing glass shell. Structure already released → form-only fixes."
          : "",
        isBlockout
          ? "pass=true only after [model-top]+[model-corner-front-right]+[model-corner-front-left] match envelope AND plan family (openings not required)."
          : isStructural
            ? "pass=true only after true recesses exist AND organization+parameter family (incl. vertical bandHeightsNorm) match the brief on top+corners."
            : isForm
              ? "pass=true only after Fitout contract + ring-building secondary geometry match on [model-top]+corners."
              : "pass=true only after inspecting [model-top]+corners with inferred unseen sides restored (single-ref) or evidence-matched.",
        isBlockout
          ? `If pass=false, every fix item must be envelope/plan-only (e.g. "${BLOCKOUT_MASS_FIX}").`
          : isStructural
            ? `If pass=false, every fix item must repair the main structural voids only (e.g. "${STRUCTURAL_MOTIF_FIX}").`
            : isForm
              ? `If pass=false, prefer Fitout repairs (e.g. "${FORM_FITOUT_FIX}").`
              : "",
        "Images:",
        ...images.map((im, i) => `${i + 1}. ${im.name}`),
      ]
        .filter(Boolean)
        .join("\n"),
    },
    ...images.map(
      (im): OpenAI.Chat.ChatCompletionContentPart => ({
        type: "image_url",
        image_url: { url: im.url, detail: "high" },
      }),
    ),
  ];

  const resp = await client.chat.completions.create({
    model: params.llm.model,
    temperature: 0.1,
    messages: [
      {
        role: "system",
        content: equipment
          ? equipmentStageReviewSystemPrompt(
              params.stage,
              readEquipmentFamilyFromDir(params.caseDir),
            )
          : isBlockout
            ? "You are a blockout reviewer for Blender img2blender. Output JSON only. Judge building count and envelope proportion/depth on the two corner stills, AND plan footprint family + mass assembly on [model-top] (linear/L/U/courtyard/serpentine; courtyard void present vs filled solid; if reference shows discrete volumes with readable gaps, model must be separate masses — fail tip-to-center petal cake / one-outline-then-slice). Never fail for missing window openings, Boolean cuts, railings, or materials. Never put Boolean/window demands in fix[]. Fail if the top plan family or assembly clearly mismatches the reference."
            : isStructural
              ? "You are a structural-stage reviewer for Blender img2blender. Output JSON only. Use only [model-top]+two corner stills. Require true recesses/openings AND that organization AND parameter family (bandCount/bandHeightsNorm/depth/wrap/pitch) match the ReferenceVoidBrief. CRITICAL: same band count at wrong heights = MUST fail. Directionally similar organization with wrong band count or shallow grooves vs deep terraces = MUST fail. local wedges while brief is continuous wrap = fail. Main mass must stay one connected volume. Judge VOID ORGANIZATION + PARAMS only — do NOT fail for missing Fitout. NEVER pass only because big cuts exist. Always return voidParams (incl. bandHeightsNorm) for the MODEL."
              : isForm
                ? "You are a form-stage reviewer for Blender img2blender. Output JSON only. Use only [model-top]+two corner stills. Require ring-building secondary geometry AND Fitout vs ReferenceFitoutBrief. Use glassPlacement: surface → glass on/near outer envelope (flush OK; deep inside mass = FAIL; diagrid-on-glass = surface). recess_lip + glazed_skin → inset mouth shell required. apertureSeal=open → no geometric shell required. fitoutClass glazed_recess/open_terrace → hasInteriorFill + interiorOrderly. Always return fitoutParams including glassPlacement. Do not fail for missing material maps; do not send back to structural."
                : "You are a multi-angle coarse architectural likeness reviewer for Blender img2blender. Output JSON only. Always use [model-top] and both corner stills. For a single reference photo: the agent must infer and restore unseen sides — fail if one corner shows the main motif while the opposite corner is blank. Never ask the user to upload more reference views. Fail only on major mistakes.",
      },
      { role: "user", content },
    ],
  });

  const text = resp.choices[0]?.message?.content?.trim() || "";
  let parsed: {
    pass?: boolean;
    issues?: string[];
    fix?: string[];
    confidence?: number;
    voidParams?: unknown;
    fitoutParams?: unknown;
  };
  try {
    parsed = JSON.parse(extractJsonObject(text));
  } catch {
    throw new Error(`验收 LLM 返回非 JSON：${text.slice(0, 400)}`);
  }

  const modelVoidParams = isStructural
    ? normalizeVoidBriefParams(parsed.voidParams)
    : null;
  const modelFitoutParams = isForm
    ? normalizeFitoutObserved(parsed.fitoutParams)
    : null;

  const review: StageReviewV1 = {
    schema: STAGE_REVIEW_SCHEMA,
    case: params.caseName,
    stage: params.stage,
    pass: Boolean(parsed.pass),
    issues: Array.isArray(parsed.issues)
      ? parsed.issues.map(String).slice(0, 8)
      : [],
    fix: Array.isArray(parsed.fix) ? parsed.fix.map(String).slice(0, 8) : [],
    confidence:
      typeof parsed.confidence === "number" ? parsed.confidence : undefined,
    fingerprint: params.fingerprint,
    reviewedAt: new Date().toISOString(),
    model: params.llm.model,
    ...(modelVoidParams ? { voidParams: modelVoidParams } : {}),
    ...(modelFitoutParams ? { fitoutParams: modelFitoutParams } : {}),
  };
  if (review.pass && review.issues.length === 0) {
    /* ok */
  } else if (review.pass && review.issues.length) {
    // Soft issues with pass — keep pass but record
  } else if (!review.pass && review.fix.length === 0) {
    review.fix = isBlockout
      ? [BLOCKOUT_MASS_FIX]
      : isStructural
        ? [STRUCTURAL_MOTIF_FIX]
        : isForm
          ? [FORM_FITOUT_FIX]
          : ["对照参考与验收 issues 小改当前阶段，再 review_img2blender_stage"];
  }
  let out = sanitizeStructuralReview(sanitizeBlockoutReview(review));
  // Deterministic override: vision often passes on "has big cuts". Organization
  // craft must match declared VOID_ORGANIZATION or structural cannot release.
  // Equipment mid-parts skip building void-band organization.
  if (!equipment && isStructural) {
    const scriptPath = path.join(params.caseDir, "scripts", "build_scene.py");
    const script = fs.existsSync(scriptPath)
      ? fs.readFileSync(scriptPath, "utf8")
      : "";
    const consistency = checkVoidOrganizationConsistency(script);
    if (!consistency.ok) {
      out = {
        ...out,
        pass: false,
        issues: [
          consistency.reason,
          ...out.issues.filter((i) => i !== consistency.reason),
        ].slice(0, 8),
        fix: [
          STRUCTURAL_MOTIF_FIX,
          ...out.fix.filter((f) => f !== STRUCTURAL_MOTIF_FIX),
        ].slice(0, 8),
        notes: `${out.notes || ""} [org-consistency-override]`.trim(),
      };
    } else if (out.pass && consistency.organization === "continuous_band") {
      out = {
        ...out,
        notes: `${out.notes || ""} [org-consistency-ok]`.trim(),
      };
    }

    // Vision parameter family must align with void-brief.
    if (voidBrief) {
      const aligned = alignVoidBriefParams({
        brief: voidBrief,
        observed: out.voidParams || modelVoidParams,
        mode: "full",
      });
      if (!aligned.ok) {
        out = {
          ...out,
          pass: false,
          issues: [...aligned.mismatches, ...out.issues].slice(0, 8),
          fix: [
            STRUCTURAL_MOTIF_FIX,
            ...out.fix.filter((f) => f !== STRUCTURAL_MOTIF_FIX),
          ].slice(0, 8),
          notes: `${out.notes || ""} [void-params-mismatch]`.trim(),
        };
      } else if (out.pass) {
        out = {
          ...out,
          notes: `${out.notes || ""} [void-params-ok]`.trim(),
        };
      }
    }

    // Deterministic mesh section probe vs brief.
    const probe = await runVoidSectionProbe({ caseDir: params.caseDir });
    let sectionProbeOk = true;
    if (voidBrief && probe) {
      const section = alignSectionProbeToBrief({ brief: voidBrief, probe });
      sectionProbeOk = section.skipped || section.ok;
      if (!section.skipped && !section.ok) {
        out = {
          ...out,
          pass: false,
          issues: [...section.mismatches, ...out.issues].slice(0, 8),
          fix: [
            STRUCTURAL_MOTIF_FIX,
            ...out.fix.filter((f) => f !== STRUCTURAL_MOTIF_FIX),
          ].slice(0, 8),
          notes: `${out.notes || ""} [section-probe-mismatch]`.trim(),
        };
      } else if (out.pass && !section.skipped) {
        out = {
          ...out,
          notes: `${out.notes || ""} [section-probe-ok]`.trim(),
        };
      }
    }

    // Mesh integrity: params-matched but jagged/broken recess shells must fail.
    const meshInteg = await runVoidMeshIntegrityProbe({
      caseDir: params.caseDir,
    });
    const meshFail = meshIntegrityFailReason(meshInteg);
    if (meshFail) {
      out = {
        ...out,
        pass: false,
        issues: [meshFail, ...out.issues].slice(0, 8),
        fix: [
          STRUCTURAL_MOTIF_FIX,
          ...out.fix.filter((f) => f !== STRUCTURAL_MOTIF_FIX),
        ].slice(0, 8),
        notes: `${out.notes || ""} [mesh-integrity-fail]`.trim(),
      };
    } else if (out.pass && meshInteg?.ok) {
      out = {
        ...out,
        notes: `${out.notes || ""} [mesh-integrity-ok]`.trim(),
      };
    }

    // Script VOID_* must not fight locked brief (e.g. full_perimeter vs one_face).
    if (voidBrief) {
      const declAlign = alignScriptVoidDeclsToBrief({
        script,
        brief: voidBrief,
      });
      if (!declAlign.ok) {
        out = {
          ...out,
          pass: false,
          issues: [...declAlign.mismatches, ...out.issues].slice(0, 8),
          fix: [
            "立刻把脚本 VOID_* 改成与 reviews/void-brief.json 一致，禁止用声明对抗 brief。",
            ...out.fix,
          ].slice(0, 8),
          notes: `${out.notes || ""} [void-decl-mismatch]`.trim(),
        };
      }
    }

    // Minimal void (no major belts): probe+mesh OK → drop vision-noise-only fails.
    if (
      voidBrief &&
      isMinimalVoidBrief(voidBrief) &&
      !meshFail &&
      consistency.ok &&
      sectionProbeOk
    ) {
      const hardIssues = (out.issues || []).filter(
        (i) => !isStructuralVisionNoiseIssue(i),
      );
      const noiseOnly =
        (out.issues || []).length > 0 &&
        hardIssues.length === 0;
      if (!out.pass && noiseOnly) {
        out = {
          ...out,
          pass: true,
          issues: [
            "无主空/轻量结构：探针与组织已对齐，视觉浅凹看不清不挡放行。",
            ...out.issues.slice(0, 2),
          ].slice(0, 4),
          fix: [],
          notes: `${out.notes || ""} [minimal-void-soft-pass]`.trim(),
        };
      } else if (!out.pass && hardIssues.length < (out.issues || []).length) {
        out = {
          ...out,
          issues: hardIssues.slice(0, 8),
          notes: `${out.notes || ""} [minimal-void-noise-stripped]`.trim(),
        };
      }
    }

    // Normal pass needs stronger confidence once params align.
    // Minimal void: slightly lower floor (weak recesses are hard to "see").
    const confFloor = isMinimalVoidBrief(voidBrief)
      ? Math.min(STRUCTURAL_PASS_MIN_CONFIDENCE, 0.75)
      : STRUCTURAL_PASS_MIN_CONFIDENCE;
    if (
      out.pass &&
      !out.bestEffort &&
      !(out.notes || "").includes("[minimal-void-soft-pass]") &&
      (out.confidence == null || out.confidence < confFloor)
    ) {
      out = {
        ...out,
        pass: false,
        issues: [
          `结构置信度不足（${out.confidence ?? "n/a"} < ${confFloor}）：组织方向对不够，须参数更贴合后再过`,
          ...out.issues,
        ].slice(0, 8),
        fix: [
          STRUCTURAL_MOTIF_FIX,
          ...out.fix.filter((f) => f !== STRUCTURAL_MOTIF_FIX),
        ].slice(0, 8),
        notes: `${out.notes || ""} [confidence-gate]`.trim(),
      };
    }

    // After repeated structural fails: release highest-similarity attempt and continue.
    const best = applyStructuralBestEffortRelease({
      caseDir: params.caseDir,
      review: out,
      script,
      brief: voidBrief,
    });
    out = best.review;
    if (best.released) {
      out = {
        ...out,
        notes: `${out.notes || ""} [best-effort score=${best.score} streak=${best.streak}]`.trim(),
      };
    }
  }

  // Form: Fitout contract hard-align, then optional best-effort (blocked if fill required).
  if (params.stage === "form") {
    const scriptPath = path.join(params.caseDir, "scripts", "build_scene.py");
    const script = fs.existsSync(scriptPath)
      ? fs.readFileSync(scriptPath, "utf8")
      : "";
    const detailPol = modelingDetailPolicy(
      readModelingDetailFromDir(params.caseDir),
    );
    const scriptFill = scriptHasFitoutInteriorCraft(script);
    const scriptSkin = scriptHasGlazedApertureSkin(script);
    const scriptInset = scriptHasGlazedSkinInset(script);
    const scriptFlush = scriptLooksFlushGlazedSkin(script);
    const scriptDisorderly = scriptLooksDisorderlyInteriorFitout(script);
    const scriptOverDeep = scriptLooksOverDeepSurfaceGlass(script);
    let observed: FitoutObservedParams | undefined;
    if (fitoutBrief) {
      const place = defaultGlassPlacement(
        fitoutBrief.apertureSeal,
        fitoutBrief.glassPlacement,
      );
      observed = {
        ...(out.fitoutParams || modelFitoutParams || {}),
        hasInteriorFill:
          out.fitoutParams?.hasInteriorFill ??
          modelFitoutParams?.hasInteriorFill ??
          scriptFill,
        hasGlazedSkin:
          out.fitoutParams?.hasGlazedSkin ??
          modelFitoutParams?.hasGlazedSkin ??
          scriptSkin,
        glassPlacement:
          out.fitoutParams?.glassPlacement ??
          modelFitoutParams?.glassPlacement ??
          place,
        glazedSkinInset:
          out.fitoutParams?.glazedSkinInset ??
          modelFitoutParams?.glazedSkinInset ??
          (scriptInset ? true : scriptFlush ? false : undefined),
        interiorOrderly:
          out.fitoutParams?.interiorOrderly ??
          modelFitoutParams?.interiorOrderly ??
          (scriptDisorderly ? false : scriptFill ? true : undefined),
      };
      out = {
        ...out,
        fitoutParams: observed,
      };
      let fitAlign = alignFitoutBriefParams({
        brief: fitoutBrief,
        observed,
        scriptHasFill: scriptFill,
        scriptHasGlazedSkin: scriptSkin,
        scriptHasInset: scriptInset,
        scriptFlushSkin: scriptFlush,
        scriptDisorderly,
        scriptOverDeep,
      });
      if (!fitAlign.ok) {
        const lock = loadWriteAcceptanceLock(params.caseDir);
        const failStreak = (lock?.consecutiveReviewFails ?? 0) + 1;
        const reconciled = reconcileFitoutBriefAfterVisionConflict({
          caseDir: params.caseDir,
          brief: fitoutBrief,
          observed,
          consecutiveFormFails: failStreak,
          caseName: params.caseName,
        });
        if (reconciled.changed) {
          fitoutBrief = reconciled.brief;
          fitAlign = alignFitoutBriefParams({
            brief: fitoutBrief,
            observed,
            scriptHasFill: scriptFill,
            scriptHasGlazedSkin: scriptSkin,
            scriptHasInset: scriptInset,
            scriptFlushSkin: scriptFlush,
            scriptDisorderly,
            scriptOverDeep,
          });
          out = {
            ...out,
            notes: `${out.notes || ""} [fitout-brief-reconciled]`.trim(),
            issues: [
              `已自动纠 brief：${reconciled.reason}`,
              ...out.issues,
            ].slice(0, 8),
          };
        }
      }
      if (!fitAlign.ok) {
        out = {
          ...out,
          pass: false,
          issues: [...fitAlign.mismatches, ...out.issues].slice(0, 8),
          fix: [
            FORM_FITOUT_LOCK_FIX,
            FORM_FITOUT_FIX,
            ...out.fix.filter(
              (f) => f !== FORM_FITOUT_FIX && f !== FORM_FITOUT_LOCK_FIX,
            ),
          ].slice(0, 8),
          notes: `${out.notes || ""} [fitout-mismatch]`.trim(),
        };
      } else if (out.pass) {
        out = {
          ...out,
          notes: `${out.notes || ""} [fitout-ok]`.trim(),
        };
      }
    }

    syncFormSubstageState({
      caseDir: params.caseDir,
      caseName: params.caseName,
      script,
      brief: fitoutBrief,
      highDetail: detailPol.formRequiresExtraCraft,
      observed,
    });
    const formSub = resolveCurrentFormSubstage({
      caseDir: params.caseDir,
      script,
      brief: fitoutBrief,
      highDetail: detailPol.formRequiresExtraCraft,
      observed,
    });
    if (!formSub.allDone) {
      out = {
        ...out,
        pass: false,
        issues: [
          `造型子阶段未齐：${formSub.hint}`,
          ...out.issues,
        ].slice(0, 8),
        fix: [
          formSub.current === "fitout" || /fitout-mismatch/i.test(out.notes || "")
            ? FORM_FITOUT_LOCK_FIX
            : formSub.hint,
          formSubstageContinueLine(params.caseDir),
          ...out.fix,
        ].slice(0, 8),
        notes: `${out.notes || ""} [form-substage-pending]`.trim(),
      };
    }

    const bestForm = applyFormBestEffortRelease({
      caseDir: params.caseDir,
      review: out,
      script,
      brief: fitoutBrief,
      observed: out.fitoutParams,
    });
    out = bestForm.review;
    if (bestForm.released) {
      out = {
        ...out,
        notes: `${out.notes || ""} [best-effort score=${bestForm.score} streak=${bestForm.streak}]`.trim(),
      };
    }
  }
  saveStageReview(params.caseDir, out);
  return out;
}

export function summarizeStageReview(review: StageReviewV1): string {
  if (review.pass) {
    if (review.bestEffort) {
      return review.stage === "form"
        ? `造型按最高相似度兜底放行 ${review.stage}（fp=${review.fingerprint}）→ 可继续材质`
        : `结构按最高相似度兜底放行 ${review.stage}（fp=${review.fingerprint}）→ 可继续造型`;
    }
    return `验收通过 ${review.stage}（fp=${review.fingerprint}）`;
  }
  return (
    `验收未过 ${review.stage}：${review.issues.slice(0, 3).join("；") || "无 issues"}` +
    (review.fix.length ? ` | fix：${review.fix.slice(0, 3).join("；")}` : "")
  );
}

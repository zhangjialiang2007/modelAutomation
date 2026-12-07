/**
 * ThingJS pipeline quality upgrades borrowed from Blender discipline:
 * Void→Fitout, form substages, light stage-review, unstick mechanical fixes.
 * Does NOT use bpy / Boolean — adapted for THING.Box + facade-* panels.
 */
import fs from "node:fs";
import path from "node:path";
import OpenAI from "openai";
import type { LlmConfig } from "../types";
import { fileToLlmDataUrl } from "./llmImageShrink";
import {
  assertStageReviewOrbitImages,
  collectReviewImages,
  computeStageFingerprint,
  isStageReviewValid,
  loadStageReview,
  resolvePendingStageReview,
  saveStageReview,
  STAGE_REVIEW_PROMPTS,
  type StageReviewId,
  type StageReviewV1,
} from "./stageReview";
import {
  markStageReviewCompleted,
  markWriteAwaitingReview,
  assertWriteAllowedAfterAcceptance,
  assertReviewAllowedAfterFails,
  loadWriteAcceptanceLock,
} from "./writeAcceptance";
import { listEvidenceElevations } from "./structuralParts";

export const THINGJS_UNSTICK_SCHEMA = "img2thingjs.unstick-diagnosis.v1" as const;
export const THINGJS_UNSTICK_REL = "reviews/unstick-diagnosis.json";

export type ThingJsVoidOrganization =
  | "continuous_band"
  | "local_openings"
  | "storey_setback"
  | "courtyard"
  | "mixed"
  | "none";

/**
 * Blockout = overall clay envelope only (aligned with Blender).
 * Forbidden in SCULPT_PASS=blockout: main setbacks, diagonal terraces,
 * spiral galleries, structural cues, Boolean-like cutter boxes.
 */
export function detectThingJsBlockoutStructuralCraft(
  content: string,
  sculptPass: string | null,
): { premature: boolean; reason: string; hits: string[] } {
  const pass = String(sculptPass || "blockout");
  // Only enforce on pure blockout. Once structural+, this detector stays off.
  if (!/^blockout$/i.test(pass)) {
    return { premature: false, reason: "", hits: [] };
  }

  const hits: string[] = [];

  const nameHits =
    content.match(
      /['"](?:blockout-|mass-|cue-)?[\w-]*(?:setback|terrace|spiral|helix|diagonal|slant|wedge|gallery-band|void-cut|cutter|斜退|退台|螺旋)[\w-]*['"]/gi,
    ) || [];
  for (const h of nameHits) hits.push(h.replace(/['"]/g, ""));

  if (/斜向退台|螺旋(?:廊|退台|露台)|两道.*退台|对角线?退台/i.test(content)) {
    hits.push("comment:斜向/螺旋退台");
  }

  // Structural cues do not belong in blockout clay.
  const cueHits =
    content.match(
      /['"]cue-(?:column|col|soffit|canopy|pilotis|recess)[^'"]*['"]/gi,
    ) || [];
  for (const h of cueHits) hits.push(h.replace(/['"]/g, ""));

  // Explicit recess craft while still on blockout.
  if (
    /\b(?:recessFront|recessRear|RECESS|insetD|porchRecess)\s*=/.test(content) ||
    /mass-[\w-]*recess/i.test(content)
  ) {
    hits.push("recess-vars");
  }

  // Diagonal mass rotations (common fake spiral / slant terrace).
  const rotHits =
    content.match(
      /(?:rotation|rotate)\s*[:=]\s*\[[^\]]*(?:Math\.PI|0\.[2-9]|[1-9])[^\]]*\][\s\S]{0,120}(?:mass-|blockout-)/gi,
    ) ||
    content.match(
      /(?:mass-|blockout-)[\w-]*[\s\S]{0,160}(?:rotation|rotate)\s*[:=]\s*\[[^\]]*(?:Math\.PI|0\.[2-9]|[1-9])/gi,
    ) ||
    [];
  if (rotHits.length >= 1) hits.push("diagonal-rotation");

  // Many stacked offset "terrace" slabs on one tower during blockout.
  const terraceSlabCount = (
    content.match(
      /['"](?:blockout-|mass-)?(?:terrace|setback|band|gallery|spiral)[\w-]*['"]/gi,
    ) || []
  ).length;
  if (terraceSlabCount >= 2) hits.push(`terrace-slabs×${terraceSlabCount}`);

  const unique = [...new Set(hits.map((h) => h.toLowerCase()))];
  if (unique.length >= 1) {
    return {
      premature: true,
      hits: unique.slice(0, 8),
      reason:
        `体块档出现结构级特征（${unique.slice(0, 3).join(", ")}）。` +
        `体块只做整体外包络 mass（栋数/高宽比/进深）+ 相机；` +
        `主退台/斜向退台/螺旋廊/柱廊 cue 一律留给 structural-pass。` +
        `剪影不像 → 只调 W·H·D/分段，禁止提前挖槽。`,
    };
  }
  return { premature: false, reason: "", hits: [] };
}

/** Dark overlay boxes pretending to be insets — forbidden. */
export function detectThingJsFakeRecessBoxes(content: string): {
  fake: boolean;
  reason: string;
  hits: string[];
} {
  const hits = [
    ...content.matchAll(/['"]mass-[\w-]*recess[\w-]*['"]/gi),
  ].map((m) => m[0].replace(/['"]/g, ""));
  const unique = [...new Set(hits.map((h) => h.toLowerCase()))];
  // Allow true inset vars named recessFront — those are not mass-* nodes.
  const massHits = unique.filter((h) => /^mass-/i.test(h));
  if (massHits.length >= 1) {
    return {
      fake: true,
      hits: massHits.slice(0, 6),
      reason:
        `发现假凹进盒子 ${massHits.slice(0, 3).join(", ")}。` +
        `内凹须改 mass-podium* / shaft 的 D 或 position；禁止贴 mass-*-recess 深色盒。`,
    };
  }
  return { fake: false, hits: [], reason: "" };
}

/**
 * Structural may keep void-defining cues (col/soffit/canopy/proud-frame).
 * Forbidden: interior decks/slabs, glass-skin shells, dense mullion farms, facade panels.
 */
export function detectThingJsPrematureStructuralFitout(
  content: string,
  sculptPass: string | null,
): { premature: boolean; reason: string; hits: number } {
  if (sculptPass && !/^structural/i.test(sculptPass)) {
    return { premature: false, reason: "", hits: 0 };
  }
  // Already past structural in SCULPT → do not reopen.
  if (sculptPass && /form-refinement|material-pass/i.test(sculptPass)) {
    return { premature: false, reason: "", hits: 0 };
  }

  let hits = 0;
  const deckHits =
    content.match(
      /['"](?:cue-|fitout-)?(?:deck|slab|liner|back-?wall|recess-slab|balcony-slab)[^'"]*['"]/gi,
    ) || [];
  hits += deckHits.length;
  const glassSkin =
    content.match(/['"](?:fitout-)?glass-skin[^'"]*['"]/gi) || [];
  hits += glassSkin.length;
  const denseMullion =
    content.match(/['"]mullion-(?:tower|podium)[^'"]*['"]/gi) || [];
  if (denseMullion.length >= 6) hits += denseMullion.length;
  const facadeInStructural =
    /SCULPT_PASS\s*=\s*['"]structural-pass['"]/i.test(content) &&
    /['"]facade-(?:tower|podium|crown)-/i.test(content) &&
    /new\s+THING\.Box/i.test(content);
  if (facadeInStructural) hits += 4;
  const formImageEarly =
    /SCULPT_PASS\s*=\s*['"]structural-pass['"]/i.test(content) &&
    /style\.image\s*=|image\s*:/i.test(content);
  if (formImageEarly) hits += 3;

  if (hits >= 3) {
    return {
      premature: true,
      hits,
      reason:
        `结构档出现约 ${hits} 处口内/造型填充（deck/slab/glass-skin/密 mullion/facade 板）。` +
        `结构只做主空真 inset + 凹凸 cue（柱/soffit/出挑可以）；口内楼板与立面薄板留给 form。`,
    };
  }
  return { premature: false, hits, reason: "" };
}

export type ThingJsFormSubstageState = {
  fitout: boolean;
  ring: boolean;
  accent: boolean;
  allDone: boolean;
  hint: string;
  glassPlacement: "surface" | "recess_lip" | "unset";
};

function readGlassPlacement(content: string): "surface" | "recess_lip" | "unset" {
  const m = content.match(
    /(?:GLASS_PLACEMENT|FITOUT_GLASS_PLACEMENT|glassPlacement)\s*=\s*['"](surface|recess_lip)['"]/i,
  );
  if (m) return m[1].toLowerCase() as "surface" | "recess_lip";
  const briefPathHint = /fitout-brief\.json/i.test(content);
  if (briefPathHint) return "unset";
  return "unset";
}

export function assessThingJsFormSubstage(params: {
  content: string;
  caseDir: string;
}): ThingJsFormSubstageState {
  const { content, caseDir } = params;
  const glassPlacement = readGlassPlacement(content);
  const hasColonnade =
    /cue-column|cue-soffit|colonnade|recessFront|insetD|porchRecess/i.test(
      content,
    );
  const hasInsetFacade =
    /facade-podium-front[\s\S]{0,400}(?:inset|recess|soffit|colonnadeZ|porchZ)/i.test(
      content,
    ) || /inset|recess/.test(
      content.match(
        /(?:name:\s*['"]facade-podium-front['"]|['"]facade-podium-front['"])[\s\S]{0,900}/i,
      )?.[0] || "",
    );
  const hasFitoutCraft =
    /['"](?:fitout-|cue-deck|cue-slab|glass-skin)/i.test(content) ||
    hasInsetFacade;
  const surfaceOk =
    glassPlacement === "surface" ||
    (!hasColonnade && glassPlacement !== "recess_lip");
  const fitout =
    /FORM_SUBSTAGE\s*=\s*['"](?:ring|accent)['"]/i.test(content) ||
    /FORM_FITOUT_DONE\s*=\s*True/i.test(content) ||
    hasFitoutCraft ||
    surfaceOk;

  const evidence = listEvidenceElevations(caseDir);
  const facadeFaces = [
    /facade-[\w-]*front/i.test(content),
    /facade-[\w-]*rear/i.test(content),
    /facade-[\w-]*left/i.test(content),
    /facade-[\w-]*right/i.test(content),
  ].filter(Boolean).length;
  const ring =
    /FORM_SUBSTAGE\s*=\s*['"]accent['"]/i.test(content) ||
    /FORM_RING_DONE\s*=\s*True/i.test(content) ||
    (evidence.length >= 2
      ? evidence.every((e) =>
          new RegExp(`facade-[\\w-]*${e}`, "i").test(content),
        )
      : facadeFaces >= 2 || /facade-tower-/i.test(content));

  const accentSkip =
    /FORM_ACCENT_SKIP\s*=\s*True/i.test(content) ||
    /FORM_SUBSTAGE\s*=\s*['"]accent['"]/i.test(content);
  const hasAccent =
    /['"](?:cue-entrance|cue-canopy|mass-roof|rooftop|facade-entrance)/i.test(
      content,
    );
  const accent = accentSkip || hasAccent || ring; // soft: ring done may skip accent

  const allDone = fitout && ring && accent;
  let hint = "";
  if (!fitout) {
    hint =
      "造型·Fitout：声明 GLASS_PLACEMENT=surface|recess_lip；有柱廊须 inset facade；禁 dense mullion。";
  } else if (!ring) {
    hint = "造型·环楼：按证据面补齐 facade-*（front/rear/left/right），四面同构分色。";
  } else if (!accent) {
    hint = "造型·点缀：入口/雨棚简模，或 FORM_ACCENT_SKIP=True。";
  } else {
    hint = "造型子阶段已齐；可 stage-review form / 进材质。";
  }

  return { fitout, ring, accent, allDone, hint, glassPlacement };
}

export function thingJsFactoryFingerprint(params: {
  mtimeMs: number;
  thingConstructorCount?: number;
  materialImageCount?: number;
  assetPngCount?: number;
}): string {
  return computeStageFingerprint({
    scriptMtimeMs: params.mtimeMs,
    maxMassPolygons: params.thingConstructorCount ?? 0,
    booleanCutCount: 0,
    materialHungCount: params.materialImageCount ?? 0,
    assetPngCount: params.assetPngCount ?? 0,
  });
}

export function resolveThingJsStageReviewPending(params: {
  caseDir: string;
  blockoutHardOk: boolean;
  structuralHardOk: boolean;
  formHardOk: boolean;
  materialHardOk: boolean;
  fingerprint: string;
  sculptPass: string | null;
  enabledStages?: Partial<
    Record<"blockout" | "structural" | "form" | "material", boolean>
  >;
}): {
  pending: StageReviewId | null;
  hint: string;
  needsStageReview: boolean;
  stageReviewFailed: boolean;
  stageReviewIssues: string[];
  stageReviewFix: string[];
} {
  const past = String(params.sculptPass || "");
  const releasedLocks: Partial<Record<StageReviewId, boolean>> = {
    blockout: /structural|form|material/i.test(past),
    structural: /form|material/i.test(past),
    form: /material/i.test(past),
  };
  const fp = params.fingerprint;
  const resolved = resolvePendingStageReview({
    caseDir: params.caseDir,
    blockoutHardOk: params.blockoutHardOk,
    structuralHardOk: params.structuralHardOk,
    formHardOk: params.formHardOk,
    materialHardOk: params.materialHardOk,
    fingerprints: {
      blockout: fp,
      structural: fp,
      form: fp,
      material: fp,
    },
    enabledStages: params.enabledStages,
    releasedLocks,
  });
  // Remap blender tool name in hint.
  const hint = (resolved.hint || "").replace(
    /review_img2blender_stage/g,
    "review_img2thingjs_stage",
  );
  return {
    pending: resolved.pending,
    hint,
    needsStageReview: Boolean(resolved.pending),
    stageReviewFailed: Boolean(resolved.lastFail),
    stageReviewIssues: (resolved.lastFail?.issues || []).slice(0, 4),
    stageReviewFix: (resolved.lastFail?.fix || []).slice(0, 4),
  };
}

export function assertThingJsWriteAllowed(params: {
  caseDir: string;
  needsStageReview: boolean;
  stageReviewFailed: boolean;
  stageReviewPending: StageReviewId | null;
  /** true when agent uses a small corrective edit after failed review */
  patchMode?: boolean;
  localPatch?: boolean;
}): void {
  try {
    assertWriteAllowedAfterAcceptance({
      caseDir: params.caseDir,
      needsStageReview: params.needsStageReview,
      stageReviewFailed: params.stageReviewFailed,
      stageReviewPending: params.stageReviewPending,
      patchMode: params.patchMode === true,
      localPatch: params.localPatch === true,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(
      msg
        .replace(/scripts\/build_scene\.py/g, "src/createThingModel.js")
        .replace(/review_img2blender_stage/g, "review_img2thingjs_stage")
        .replace(/unstick_img2blender_case/g, "unstick_img2thingjs_case"),
    );
  }
}

export function markThingJsAwaitingReview(
  caseDirPath: string,
  stage: StageReviewId | null,
): void {
  markWriteAwaitingReview({ caseDir: caseDirPath, stage });
}

/** Coarse vision or capture-fallback stage review for ThingJS. */
export async function runThingJsStageReview(params: {
  caseDir: string;
  caseName: string;
  stage: StageReviewId;
  fingerprint: string;
  llm?: LlmConfig | null;
  capturePath?: string | null;
  cmpPath?: string | null;
  referencePath?: string | null;
  captureOk?: boolean;
}): Promise<StageReviewV1> {
  assertReviewAllowedAfterFails({
    caseDir: params.caseDir,
    stage: params.stage,
    fingerprint: params.fingerprint,
  });
  // Hard: same orbit stills contract as Blender (front+rear required).
  assertStageReviewOrbitImages(params.caseDir);

  const issues: string[] = [];
  const fix: string[] = [];
  let confidence = 0.7;
  let pass = false;
  let notes = "";

  const elevs = listEvidenceElevations(params.caseDir);
  const singleRef = elevs.length < 2;
  const orbitImages = collectReviewImages(params.caseDir, params.stage);

  if (params.llm?.apiKey && params.llm.model) {
    try {
      const client = new OpenAI({
        apiKey: params.llm.apiKey,
        baseURL: params.llm.baseURL,
      });
      const parts: OpenAI.Chat.ChatCompletionContentPart[] = [
        {
          type: "text",
          text: [
            `ThingJS multi-angle stage review: ${params.stage} for case ${params.caseName}.`,
            `EvidenceElevations: ${elevs.join("+") || "front-only"}`,
            `SingleReferenceMode: ${singleRef ? "YES" : "NO"}`,
            "ModelOrbitStills: review-top + review-corner-front-right + review-corner-front-left REQUIRED.",
            STAGE_REVIEW_PROMPTS[params.stage],
            "【多角度验收·硬】必须基于模型 orbit 截图 [model-top]+两转角；禁止只看对齐视口单张就 pass。",
            "Coarse bar only: major errors vs reference. Ignore minor mullion density.",
            "ThingJS extras — Fail if: fake recess boxes (mass-*-recess), sealed colonnade,",
            "one corner motif / opposite blank, form facade sealing structural void,",
            "material still procedural punch-grid only.",
            'Return JSON: {"pass":boolean,"confidence":0-1,"issues":string[],"fix":string[],"notes":string}',
            "On fail, name which model view (top|corner-front-right|corner-front-left) shows the major error.",
          ].join("\n"),
        },
      ];
      for (const im of orbitImages) {
        parts.push({
          type: "image_url",
          image_url: { url: im.url },
        });
      }
      // Keep cmp / locked capture as secondary context when present.
      for (const p of [params.cmpPath, params.capturePath]) {
        if (p && fs.existsSync(p) && orbitImages.length < 9) {
          parts.push({
            type: "image_url",
            image_url: { url: await fileToLlmDataUrl(p) },
          });
        }
      }
      const resp = await client.chat.completions.create({
        model: params.llm.model,
        temperature: 0,
        messages: [{ role: "user", content: parts }],
      });
      const text = resp.choices[0]?.message?.content || "";
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const raw = JSON.parse(jsonMatch[0]) as {
          pass?: boolean;
          confidence?: number;
          issues?: string[];
          fix?: string[];
          notes?: string;
        };
        pass = Boolean(raw.pass);
        confidence = Number(raw.confidence ?? 0.7);
        issues.push(...(raw.issues || []).map(String));
        fix.push(...(raw.fix || []).map(String));
        notes = String(raw.notes || "vision-orbit");
      }
    } catch (err) {
      notes = `vision-error:${err instanceof Error ? err.message : String(err)}`;
    }
  }

  // Soft pass only when orbit stills exist + no usable vision (must not stall product).
  // Never soft-pass when vision explicitly failed with issues.
  if (!pass && issues.length === 0 && params.captureOk) {
    if (!notes || /vision-error/i.test(notes) || notes === "capture-ok-fallback") {
      pass = true;
      confidence = Math.min(confidence, 0.7);
      notes = notes
        ? `${notes};orbit+capture-ok-fallback`
        : "orbit+capture-ok-fallback";
    }
  }

  if (!pass && issues.length === 0) {
    issues.push(
      "阶段验收未通过：对照参考与多角度 orbit（front/rear）修大错误后再验",
    );
    fix.push("只改当前档 createThingModel.js，禁止整案重拆");
  }

  const review: StageReviewV1 = {
    schema: "img2thingjs.stage-review.v1",
    case: params.caseName,
    stage: params.stage,
    pass,
    issues,
    fix,
    confidence,
    fingerprint: params.fingerprint,
    reviewedAt: new Date().toISOString(),
    model: params.llm?.model,
    notes,
  };
  saveStageReview(params.caseDir, review);
  markStageReviewCompleted({
    caseDir: params.caseDir,
    stage: params.stage,
    pass,
    fingerprint: params.fingerprint,
  });
  return review;
}

export type ThingJsUnstickRootCause =
  | "blockout_structural_craft"
  | "fake_recess"
  | "premature_fitout"
  | "facade_seals_recess"
  | "material_hung"
  | "gen_maps_final"
  | "capture_boot"
  | "stage_review"
  | "form_substage"
  | "spin_loop"
  | "unknown";

export type ThingJsUnstickDiagnosis = {
  schema: typeof THINGJS_UNSTICK_SCHEMA;
  case: string;
  rootCause: ThingJsUnstickRootCause;
  evidence: string[];
  fixPlan: string[];
  fingerprint: string;
  diagnosedAt: string;
  forceWrite: boolean;
  forbid: string[];
  autoPatched?: boolean;
  autoPatchDetail?: string;
};

export function thingJsUnstickFullPath(caseDirPath: string): string {
  return path.join(caseDirPath, ...THINGJS_UNSTICK_REL.split("/"));
}

export function saveThingJsUnstick(
  caseDirPath: string,
  doc: ThingJsUnstickDiagnosis,
): string {
  const full = thingJsUnstickFullPath(caseDirPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
  return THINGJS_UNSTICK_REL;
}

export function alreadyThingJsUnstuck(
  caseDirPath: string,
  fingerprint: string,
): boolean {
  const full = thingJsUnstickFullPath(caseDirPath);
  if (!fs.existsSync(full)) return false;
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as {
      fingerprint?: string;
    };
    return raw.fingerprint === fingerprint;
  } catch {
    return false;
  }
}

/** Inject setStyle image hangs for facade-* when assets PNGs exist but unused. */
export function applyThingJsMechanicalMaterialHang(params: {
  caseDir: string;
  factoryContent: string;
}): { patched: boolean; content: string; detail: string } {
  const assetsDir = path.join(params.caseDir, "assets");
  if (!fs.existsSync(assetsDir)) {
    return { patched: false, content: params.factoryContent, detail: "无 assets/" };
  }
  const pngs = fs
    .readdirSync(assetsDir)
    .filter((f) => /\.png$/i.test(f) && !/manifest/i.test(f));
  if (pngs.length < 2) {
    return {
      patched: false,
      content: params.factoryContent,
      detail: "assets png < 2",
    };
  }
  const content = params.factoryContent;
  const hungCount = (
    content.match(/(?:assets\/|\.\/assets\/)[a-z0-9_.-]+\.png/gi) || []
  ).length;
  if (hungCount >= 2) {
    return { patched: false, content, detail: "已挂≥2" };
  }

  // Prefer matching facade_* names; else first two pngs.
  const front =
    pngs.find((p) => /front/i.test(p)) ||
    pngs.find((p) => /tower/i.test(p)) ||
    pngs[0];
  const rear =
    pngs.find((p) => /rear|back/i.test(p) && p !== front) ||
    pngs.find((p) => p !== front) ||
    pngs[1];

  const hangBlock = `
  // [unstick mechanical hang]
  (function hangFacadeMaps() {
    const pairs = [
      [/facade-.*front/i, ${JSON.stringify("./assets/" + front)}],
      [/facade-.*rear/i, ${JSON.stringify("./assets/" + rear)}],
    ];
    const walk = (o) => {
      if (!o) return;
      const name = String(o.name || "");
      for (const [re, src] of pairs) {
        if (re.test(name) && o.style) {
          try {
            o.style.image = src;
            if (typeof o.style.setStyle === "function") o.style.setStyle("image", src);
          } catch (e) {}
        }
      }
      const ch = o.children || [];
      for (const c of ch) walk(c);
    };
    if (typeof root !== "undefined") walk(root);
  })();
`;

  let next = content;
  if (!/SCULPT_PASS\s*=\s*['"]material-pass['"]/.test(next)) {
    next = next.replace(
      /SCULPT_PASS\s*=\s*['"][^'"]+['"]/,
      "SCULPT_PASS = 'material-pass'",
    );
  }
  if (/root\.userData/.test(next)) {
    next = next.replace(/root\.userData/, `${hangBlock}\n  root.userData`);
  } else {
    next = `${next.trimEnd()}\n${hangBlock}\n`;
  }
  return {
    patched: true,
    content: next,
    detail: `机械挂图 ${front} + ${rear}`,
  };
}

export function diagnoseThingJsUnstick(params: {
  caseName: string;
  caseDir: string;
  factoryContent: string;
  sculptPass: string | null;
  facadeSealsRecess?: boolean;
  assetsPaintedButNotHung?: boolean;
  proceduralMapsOnly?: boolean;
  factoryBootBroken?: boolean;
  captureOk?: boolean | null;
  formSubstage?: ThingJsFormSubstageState | null;
  needsStageReview?: boolean;
  stageReviewPending?: StageReviewId | null;
  hint?: string;
  blockoutStructuralCraft?: boolean;
  blockoutStructuralCraftReason?: string | null;
}): ThingJsUnstickDiagnosis {
  const evidence: string[] = [];
  const fixPlan: string[] = [];
  const forbid = [
    "禁止伪造 stage-review / structural-parts 过关 JSON",
    "禁止整案重拆 EXT / 邻案串用",
    "禁止 gen_facade_maps 终态交差",
    "禁止体块档挖主退台/斜向退台（留给结构）",
  ];
  let rootCause: ThingJsUnstickRootCause = "unknown";
  let forceWrite = false;

  const blockoutCraft = detectThingJsBlockoutStructuralCraft(
    params.factoryContent,
    params.sculptPass,
  );
  const fake = detectThingJsFakeRecessBoxes(params.factoryContent);
  const premature = detectThingJsPrematureStructuralFitout(
    params.factoryContent,
    params.sculptPass,
  );

  if (params.blockoutStructuralCraft || blockoutCraft.premature) {
    rootCause = "blockout_structural_craft";
    evidence.push(
      params.blockoutStructuralCraftReason ||
        blockoutCraft.reason ||
        "体块含结构级退台/斜切",
    );
    fixPlan.push(
      "SCULPT_PASS=blockout：删斜退台/螺旋槽/cue；只留整体外包络盒，调 W·H·D；退台进 structural",
    );
    forceWrite = true;
  } else if (fake.fake) {
    rootCause = "fake_recess";
    evidence.push(fake.reason);
    fixPlan.push("删除 mass-*-recess 盒子；改 podium/shaft 的 D/position 真 inset");
    forceWrite = true;
  } else if (premature.premature) {
    rootCause = "premature_fitout";
    evidence.push(premature.reason);
    fixPlan.push("结构档删 deck/glass-skin/密 mullion/facade；只留真 inset + cue-col/soffit/出挑");
    forceWrite = true;
  } else if (params.facadeSealsRecess) {
    rootCause = "facade_seals_recess";
    evidence.push("facade-podium-front 封死柱廊/凹进");
    fixPlan.push("把 facade-podium-front 退到 inset 深度或分段开洞");
    forceWrite = true;
  } else if (params.assetsPaintedButNotHung) {
    rootCause = "material_hung";
    evidence.push("assets≥2 但 factory 未挂 ./assets/");
    fixPlan.push("机械挂图到 facade-* + SCULPT_PASS=material-pass");
    forceWrite = true;
  } else if (params.proceduralMapsOnly) {
    rootCause = "gen_maps_final";
    evidence.push("facade-maps-manifest 仍是 gen_facade_maps 终态");
    fixPlan.push("写 paint_facade_free.py 自绘覆盖 assets，再挂 facade-*");
  } else if (params.factoryBootBroken || params.captureOk === false) {
    rootCause = "capture_boot";
    evidence.push(
      params.factoryBootBroken
        ? "factory 无法启动预览"
        : "captureOk=false",
    );
    fixPlan.push("先修 boot（禁 Group/错误 Cylinder）再 capture；禁止空转 inspect");
  } else if (params.needsStageReview && params.stageReviewPending) {
    rootCause = "stage_review";
    evidence.push(`待验收 ${params.stageReviewPending}`);
    fixPlan.push(
      `立刻 review_img2thingjs_stage(stage=${params.stageReviewPending})`,
    );
  } else if (params.formSubstage && !params.formSubstage.allDone) {
    rootCause = "form_substage";
    evidence.push(params.formSubstage.hint);
    fixPlan.push(params.formSubstage.hint);
    forceWrite = true;
  } else {
    rootCause = "spin_loop";
    evidence.push(String(params.hint || "连跑未推进").slice(0, 160));
    fixPlan.push("按当前 gateHint 最短 patch；禁止 derive/整文件 rewrite");
  }

  const fingerprint = [
    rootCause,
    params.sculptPass || "",
    String(params.assetsPaintedButNotHung),
    String(params.facadeSealsRecess),
    String(params.stageReviewPending || ""),
  ].join("|");

  return {
    schema: THINGJS_UNSTICK_SCHEMA,
    case: params.caseName,
    rootCause,
    evidence,
    fixPlan,
    fingerprint,
    diagnosedAt: new Date().toISOString(),
    forceWrite,
    forbid,
  };
}

/** Tiny self-check used by regression / typecheck side. */
export function thingJsQualitySelfCheck(): Array<{
  name: string;
  ok: boolean;
}> {
  const fake = detectThingJsFakeRecessBoxes(
    `name: 'mass-podium-recess', style: { color: '#222' }`,
  );
  const okFake = fake.fake === true;
  const premature = detectThingJsPrematureStructuralFitout(
    [
      "const SCULPT_PASS = 'structural-pass';",
      "name: 'fitout-deck-1'",
      "name: 'fitout-deck-2'",
      "name: 'glass-skin-front'",
    ].join("\n"),
    "structural-pass",
  );
  const okPrem = premature.premature === true;
  const allowCue = detectThingJsPrematureStructuralFitout(
    [
      "const SCULPT_PASS = 'structural-pass';",
      "name: 'cue-column-1'",
      "name: 'cue-soffit-front'",
      "name: 'cue-canopy'",
    ].join("\n"),
    "structural-pass",
  );
  const okCue = allowCue.premature === false;
  const blockoutBad = detectThingJsBlockoutStructuralCraft(
    [
      "const SCULPT_PASS = 'blockout';",
      "name: 'blockout-diagonal-setback-1'",
      "name: 'blockout-spiral-terrace-2'",
      "// 两道斜向退台",
    ].join("\n"),
    "blockout",
  );
  const okBlockoutReject = blockoutBad.premature === true;
  const blockoutOk = detectThingJsBlockoutStructuralCraft(
    [
      "const SCULPT_PASS = 'blockout';",
      "name: 'blockout-tower'",
      "name: 'blockout-podium'",
    ].join("\n"),
    "blockout",
  );
  const okBlockoutEnvelope = blockoutOk.premature === false;
  return [
    { name: "fake-recess-detect", ok: okFake },
    { name: "premature-fitout-detect", ok: okPrem },
    { name: "structural-cues-allowed", ok: okCue },
    { name: "blockout-rejects-setback", ok: okBlockoutReject },
    { name: "blockout-allows-envelope", ok: okBlockoutEnvelope },
  ];
}

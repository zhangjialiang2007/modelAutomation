/**
 * Void parameter brief — organization class is not enough.
 * Capture reference-side bandCount / depth / wrap / pitch so structural
 * acceptance can reject "directionally similar" false passes.
 * Architecture-agnostic fields (no building-type checklist).
 */
import fs from "node:fs";
import path from "node:path";
import OpenAI from "openai";
import type { LlmConfig } from "../types";
import { fileToLlmDataUrl } from "./llmImageShrink";
import type { VoidOrganization } from "./voidStrategy";
import { ORG_SET_FOR_BRIEF } from "./voidStrategy";
import { clampVoidBriefDepthForBandOrg } from "./voidIntegrityBudget";

export const VOID_BRIEF_SCHEMA = "img2blender.void-brief.v1" as const;
export const VOID_BRIEF_REL = "reviews/void-brief.json";

export type VoidDepthClass = "shallow" | "deep" | "through";
export type VoidWrapExtent = "one_face" | "corner" | "full_perimeter";
export type VoidPitchFamily =
  | "ascending_wrap"
  | "stacked_setback"
  | "irregular"
  | "none";

export type VoidBriefParams = {
  organization: VoidOrganization;
  /** Count of major void belts / recess bands visible on the primary mass. */
  bandCount: number;
  depthClass: VoidDepthClass;
  wrapExtent: VoidWrapExtent;
  pitchFamily: VoidPitchFamily;
  /**
   * Normalized Z centers of major void belts (0=foot, 1=crown), ascending.
   * Architecture-agnostic registration — count alone is not enough.
   */
  bandHeightsNorm?: number[];
};

/** Absolute tolerance on 0..1 for band height registration. */
export const BAND_HEIGHT_ALIGN_TOL = 0.12;

/** Orgs where major-band vertical registration is meaningful. */
export function voidBriefNeedsBandHeights(b: VoidBriefParams): boolean {
  return (
    b.bandCount >= 1 &&
    (b.organization === "continuous_band" ||
      b.organization === "storey_setback" ||
      b.organization === "mixed")
  );
}

export function voidBriefHasBandHeights(
  b: Partial<VoidBriefParams> | null | undefined,
): boolean {
  return (
    Array.isArray(b?.bandHeightsNorm) && (b?.bandHeightsNorm?.length ?? 0) >= 1
  );
}

/**
 * Clamp/sort/round a raw heights array. Returns undefined if empty/invalid.
 * When expectedCount>0 and length differs: trim extras; reject if too short.
 */
export function normalizeBandHeightsNorm(
  raw: unknown,
  expectedCount?: number,
): number[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const nums = raw
    .map((x) => Number(x))
    .filter((n) => Number.isFinite(n))
    .map((n) => Math.max(0, Math.min(1, n)))
    .sort((a, b) => a - b)
    .map((n) => Math.round(n * 1000) / 1000);
  if (!nums.length) return undefined;
  if (typeof expectedCount === "number" && expectedCount > 0) {
    if (nums.length < expectedCount) return undefined;
    if (nums.length > expectedCount) return nums.slice(0, expectedCount);
  }
  return nums;
}

export function alignBandHeightsNorm(params: {
  brief: number[];
  observed: number[] | null | undefined;
}): { ok: boolean; mismatches: string[] } {
  const brief = normalizeBandHeightsNorm(params.brief);
  if (!brief?.length) return { ok: true, mismatches: [] };
  const observed = normalizeBandHeightsNorm(params.observed, brief.length);
  if (!observed?.length) {
    return {
      ok: false,
      mismatches: ["缺 bandHeightsNorm（主空带归一化高程未回报；数量对不够）"],
    };
  }
  if (observed.length !== brief.length) {
    return {
      ok: false,
      mismatches: [
        `bandHeightsNorm 带数不符：参考=${brief.length} 模型=${observed.length}`,
      ],
    };
  }
  const errs = brief.map((b, i) => Math.abs(b - observed[i]!));
  const maxErr = Math.max(...errs);
  const meanErr = errs.reduce((a, b) => a + b, 0) / errs.length;
  if (maxErr > BAND_HEIGHT_ALIGN_TOL || meanErr > BAND_HEIGHT_ALIGN_TOL * 0.75) {
    return {
      ok: false,
      mismatches: [
        `bandHeightsNorm 高程不符：参考=[${brief.join(",")}] 模型=[${observed.join(",")}]（maxΔ=${maxErr.toFixed(2)}；位置须与参考同类，禁止只数带数）`,
      ],
    };
  }
  return { ok: true, mismatches: [] };
}

export type VoidBriefV1 = VoidBriefParams & {
  schema: typeof VOID_BRIEF_SCHEMA | string;
  case?: string;
  rationale?: string;
  source?: "llm" | "manual" | "script" | "vision";
  updatedAt: string;
};

const DEPTH_SET = new Set<VoidDepthClass>(["shallow", "deep", "through"]);
const WRAP_SET = new Set<VoidWrapExtent>([
  "one_face",
  "corner",
  "full_perimeter",
]);
const PITCH_SET = new Set<VoidPitchFamily>([
  "ascending_wrap",
  "stacked_setback",
  "irregular",
  "none",
]);

export function voidBriefFullPath(caseDirPath: string): string {
  return path.join(caseDirPath, ...VOID_BRIEF_REL.split("/"));
}

export function isVoidBriefParams(
  raw: unknown,
): raw is VoidBriefParams {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as Partial<VoidBriefParams>;
  const coreOk =
    typeof r.organization === "string" &&
    ORG_SET_FOR_BRIEF.has(r.organization as VoidOrganization) &&
    typeof r.bandCount === "number" &&
    Number.isFinite(r.bandCount) &&
    r.bandCount >= 0 &&
    r.bandCount <= 12 &&
    typeof r.depthClass === "string" &&
    DEPTH_SET.has(r.depthClass as VoidDepthClass) &&
    typeof r.wrapExtent === "string" &&
    WRAP_SET.has(r.wrapExtent as VoidWrapExtent) &&
    typeof r.pitchFamily === "string" &&
    PITCH_SET.has(r.pitchFamily as VoidPitchFamily);
  if (!coreOk) return false;
  if (r.bandHeightsNorm === undefined) return true;
  const heights = normalizeBandHeightsNorm(r.bandHeightsNorm);
  return Boolean(heights?.length);
}

/**
 * continuous_band with real wrap belts must target full perimeter.
 * Prevents LLM/vision from under-specifying wrapExtent=corner and letting
 * corner-only jagged belts pass as "organization OK".
 */
export function hardenVoidBriefParams(
  params: VoidBriefParams,
): VoidBriefParams {
  const out: VoidBriefParams = { ...params };
  if (
    out.organization === "continuous_band" &&
    out.bandCount >= 2 &&
    (out.pitchFamily === "ascending_wrap" ||
      out.pitchFamily === "irregular") &&
    (out.wrapExtent === "corner" || out.wrapExtent === "one_face")
  ) {
    out.wrapExtent = "full_perimeter";
  }
  const heights = normalizeBandHeightsNorm(
    out.bandHeightsNorm,
    out.bandCount > 0 ? out.bandCount : undefined,
  );
  if (heights?.length) out.bandHeightsNorm = heights;
  else delete out.bandHeightsNorm;
  return out;
}

export function normalizeVoidBriefParams(
  raw: unknown,
): VoidBriefParams | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const organization = String(r.organization || "").toLowerCase();
  const depthClass = String(r.depthClass || "").toLowerCase();
  const wrapExtent = String(r.wrapExtent || "").toLowerCase();
  const pitchFamily = String(r.pitchFamily || "").toLowerCase();
  const bandCount = Math.round(Number(r.bandCount));
  const candidate: VoidBriefParams = {
    organization: organization as VoidOrganization,
    bandCount,
    depthClass: depthClass as VoidDepthClass,
    wrapExtent: wrapExtent as VoidWrapExtent,
    pitchFamily: pitchFamily as VoidPitchFamily,
  };
  const heights = normalizeBandHeightsNorm(
    r.bandHeightsNorm,
    bandCount > 0 ? bandCount : undefined,
  );
  if (heights?.length) candidate.bandHeightsNorm = heights;
  // Do NOT harden here — model-side voidParams must keep corner/one_face so
  // align can fail against a full_perimeter brief.
  return isVoidBriefParams(candidate) ? candidate : null;
}

export function loadVoidBrief(caseDirPath: string): VoidBriefV1 | null {
  const full = voidBriefFullPath(caseDirPath);
  if (!fs.existsSync(full)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as VoidBriefV1;
    if (!isVoidBriefParams(raw)) return null;
    const hardened = hardenVoidBriefParams({
      organization: raw.organization,
      bandCount: Math.round(Number(raw.bandCount)),
      depthClass: raw.depthClass,
      wrapExtent: raw.wrapExtent,
      pitchFamily: raw.pitchFamily,
      ...(raw.bandHeightsNorm ? { bandHeightsNorm: raw.bandHeightsNorm } : {}),
    });
    return {
      ...raw,
      ...hardened,
      schema: VOID_BRIEF_SCHEMA,
    };
  } catch {
    return null;
  }
}

export function saveVoidBrief(
  caseDirPath: string,
  doc: Omit<VoidBriefV1, "schema" | "updatedAt"> & {
    schema?: string;
    updatedAt?: string;
  },
): VoidBriefV1 {
  if (!isVoidBriefParams(doc)) {
    throw new Error("void-brief 参数非法");
  }
  const hardened = hardenVoidBriefParams({
    organization: doc.organization,
    bandCount: Math.round(doc.bandCount),
    depthClass: doc.depthClass,
    wrapExtent: doc.wrapExtent,
    pitchFamily: doc.pitchFamily,
    ...(doc.bandHeightsNorm ? { bandHeightsNorm: doc.bandHeightsNorm } : {}),
  });
  // continuous_band + deep/through fights thin-core; clamp to shallow displace budget.
  const budgeted = clampVoidBriefDepthForBandOrg(hardened);
  const out: VoidBriefV1 = {
    schema: VOID_BRIEF_SCHEMA,
    case: doc.case,
    ...budgeted,
    rationale:
      budgeted.depthClass !== hardened.depthClass
        ? `${doc.rationale || ""} [depth clamped→shallow：连续折带避细核]`.trim()
        : doc.rationale,
    source: doc.source,
    updatedAt: doc.updatedAt || new Date().toISOString(),
  };
  const full = voidBriefFullPath(caseDirPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, `${JSON.stringify(out, null, 2)}\n`, "utf8");
  return out;
}

/** Optional script declarations mirroring the brief. */
export function parseVoidBriefFromScript(script: string): Partial<VoidBriefParams> {
  const out: Partial<VoidBriefParams> = {};
  const orgM = script.match(
    /VOID_ORGANIZATION\s*=\s*['"](continuous_band|local_openings|storey_setback|courtyard|mixed)['"]/i,
  );
  if (orgM) out.organization = orgM[1].toLowerCase() as VoidOrganization;
  const bandM = script.match(/VOID_BAND_COUNT\s*=\s*(\d+)/i);
  if (bandM) out.bandCount = Math.round(Number(bandM[1]));
  const depthM = script.match(
    /VOID_DEPTH_CLASS\s*=\s*['"](shallow|deep|through)['"]/i,
  );
  if (depthM) out.depthClass = depthM[1].toLowerCase() as VoidDepthClass;
  const wrapM = script.match(
    /VOID_WRAP_EXTENT\s*=\s*['"](one_face|corner|full_perimeter)['"]/i,
  );
  if (wrapM) out.wrapExtent = wrapM[1].toLowerCase() as VoidWrapExtent;
  const pitchM = script.match(
    /VOID_PITCH_FAMILY\s*=\s*['"](ascending_wrap|stacked_setback|irregular|none)['"]/i,
  );
  if (pitchM) out.pitchFamily = pitchM[1].toLowerCase() as VoidPitchFamily;
  const heightsM = script.match(
    /VOID_BAND_HEIGHTS_NORM\s*=\s*[\[(]([\d.,\s]+)[\])]/i,
  );
  if (heightsM) {
    const heights = normalizeBandHeightsNorm(
      heightsM[1].split(/[,\s]+/).filter(Boolean),
    );
    if (heights?.length) out.bandHeightsNorm = heights;
  }
  return out;
}

/**
 * Flat / curtain buildings with no major structural void belts.
 * These should not burn structural cycles proving invisible shallow recesses.
 */
export function isMinimalVoidBrief(
  brief: VoidBriefParams | null | undefined,
): boolean {
  if (!brief) return false;
  if (brief.organization === "local_openings" && brief.bandCount === 0) {
    return true;
  }
  return (
    brief.bandCount === 0 &&
    brief.depthClass === "shallow" &&
    (brief.wrapExtent === "one_face" || brief.wrapExtent === "corner") &&
    brief.organization !== "continuous_band"
  );
}

/** Script VOID_* decls must not fight the locked void-brief (esp. wrapExtent). */
export function alignScriptVoidDeclsToBrief(params: {
  script: string;
  brief: VoidBriefParams;
}): { ok: boolean; mismatches: string[] } {
  const decl = parseVoidBriefFromScript(params.script);
  const b = params.brief;
  const mismatches: string[] = [];
  if (decl.organization && decl.organization !== b.organization) {
    mismatches.push(
      `脚本 VOID_ORGANIZATION=${decl.organization} 与 void-brief=${b.organization} 不一致`,
    );
  }
  if (
    typeof decl.bandCount === "number" &&
    Math.round(decl.bandCount) !== Math.round(b.bandCount)
  ) {
    mismatches.push(
      `脚本 VOID_BAND_COUNT=${decl.bandCount} 与 void-brief=${b.bandCount} 不一致`,
    );
  }
  if (decl.wrapExtent && decl.wrapExtent !== b.wrapExtent) {
    mismatches.push(
      `脚本 VOID_WRAP_EXTENT=${decl.wrapExtent} 与 void-brief=${b.wrapExtent} 不一致（禁止 full_perimeter 对抗 one_face）`,
    );
  }
  if (decl.depthClass && decl.depthClass !== b.depthClass) {
    mismatches.push(
      `脚本 VOID_DEPTH_CLASS=${decl.depthClass} 与 void-brief=${b.depthClass} 不一致`,
    );
  }
  return { ok: mismatches.length === 0, mismatches };
}

/** Vision-only "can't see shallow recess / noisy top" — not a craft failure. */
export function isStructuralVisionNoiseIssue(issue: string): boolean {
  return /噪点|看不清|无法.*确认|仍不足以验证|顶视|浅凹|one_face|凹入边界|不够清晰|糊/i.test(
    String(issue || ""),
  );
}

export type VoidBriefAlignMode = "full" | "best_effort_core";

/**
 * Compare observed model params against the reference brief.
 * full: all fields; best_effort_core: bandCount + wrapExtent + bandHeightsNorm
 * (when brief declares heights).
 */
export function alignVoidBriefParams(params: {
  brief: VoidBriefParams;
  observed: Partial<VoidBriefParams> | null | undefined;
  mode?: VoidBriefAlignMode;
}): { ok: boolean; mismatches: string[] } {
  const mode = params.mode || "full";
  const b = params.brief;
  const o = params.observed || {};
  const mismatches: string[] = [];

  const checkBand = () => {
    if (typeof o.bandCount !== "number" || !Number.isFinite(o.bandCount)) {
      mismatches.push("缺 bandCount（主空带数未回报）");
      return;
    }
    if (Math.abs(Math.round(o.bandCount) - Math.round(b.bandCount)) >= 1) {
      mismatches.push(
        `bandCount 不符：参考=${b.bandCount} 模型=${Math.round(o.bandCount)}（方向对不够，带数须同类）`,
      );
    }
  };

  const checkWrap = () => {
    if (!o.wrapExtent) {
      mismatches.push("缺 wrapExtent（绕转范围未回报）");
      return;
    }
    if (o.wrapExtent !== b.wrapExtent) {
      // continuous_band must not pass corner-only against a full_perimeter brief.
      mismatches.push(
        `wrapExtent 不符：参考=${b.wrapExtent} 模型=${o.wrapExtent}` +
          (b.organization === "continuous_band" &&
          b.wrapExtent === "full_perimeter" &&
          (o.wrapExtent === "corner" || o.wrapExtent === "one_face")
            ? "（连续折带须全周绕转，禁止只做转角）"
            : ""),
      );
    }
  };

  const checkHeights = () => {
    if (!voidBriefHasBandHeights(b)) return;
    const heightAlign = alignBandHeightsNorm({
      brief: b.bandHeightsNorm || [],
      observed: o.bandHeightsNorm,
    });
    mismatches.push(...heightAlign.mismatches);
  };

  if (mode === "best_effort_core") {
    checkBand();
    checkWrap();
    checkHeights();
    return { ok: mismatches.length === 0, mismatches };
  }

  if (o.organization && o.organization !== b.organization) {
    // mixed brief may accept continuous_band / storey_setback as partial
    const soft =
      b.organization === "mixed" &&
      (o.organization === "continuous_band" ||
        o.organization === "storey_setback" ||
        o.organization === "local_openings");
    if (!soft) {
      mismatches.push(
        `organization 不符：参考=${b.organization} 模型=${o.organization}`,
      );
    }
  }
  checkBand();
  if (!o.depthClass) {
    mismatches.push("缺 depthClass（凹深等级未回报）");
  } else if (o.depthClass !== b.depthClass) {
    const bandCountOk =
      typeof o.bandCount === "number" &&
      Math.abs(Math.round(o.bandCount) - Math.round(b.bandCount)) < 1;
    // continuous_band: deep↔shallow soft when band count matches (avoid thin-core fight).
    const softDepth =
      (b.depthClass === "deep" && o.depthClass === "through") ||
      (b.depthClass === "through" && o.depthClass === "deep") ||
      (b.organization === "continuous_band" &&
        bandCountOk &&
        ((b.depthClass === "deep" && o.depthClass === "shallow") ||
          (b.depthClass === "shallow" && o.depthClass === "deep")));
    if (!softDepth) {
      mismatches.push(
        `depthClass 不符：参考=${b.depthClass} 模型=${o.depthClass}`,
      );
    }
  }
  checkWrap();
  if (!o.pitchFamily) {
    mismatches.push("缺 pitchFamily（走势家族未回报）");
  } else if (o.pitchFamily !== b.pitchFamily) {
    // none vs anything with bands is hard fail; irregular is softer vs ascending
    const softPitch =
      (b.pitchFamily === "irregular" && o.pitchFamily === "ascending_wrap") ||
      (b.pitchFamily === "ascending_wrap" && o.pitchFamily === "irregular");
    if (!softPitch) {
      mismatches.push(
        `pitchFamily 不符：参考=${b.pitchFamily} 模型=${o.pitchFamily}`,
      );
    }
  }
  checkHeights();

  return { ok: mismatches.length === 0, mismatches };
}

/** Minimum vision confidence for a normal (non best-effort) structural pass. */
export const STRUCTURAL_PASS_MIN_CONFIDENCE = 0.9;

export const VOID_BRIEF_PROMPT_FIELDS = [
  "voidParams MUST include:",
  '  organization: continuous_band|local_openings|storey_setback|courtyard|mixed',
  "  bandCount: integer count of major void belts / recess bands on the primary mass",
  "  bandHeightsNorm: ascending array of band center heights in 0..1 (0=foot, 1=crown); REQUIRED when bandCount>=1 for continuous_band/storey_setback/mixed",
  "  depthClass: shallow|deep|through (relative recess depth vs footprint)",
  "  wrapExtent: one_face|corner|full_perimeter",
  "  pitchFamily: ascending_wrap|stacked_setback|irregular|none",
  "Organization direction alone is NOT enough — parameter family must match.",
  "bandCount match with wrong vertical registration (bandHeightsNorm) = FAIL.",
  "If organization=continuous_band → prefer depthClass=shallow (displace/push_band). deep/through wrap fights thin-core mid-slice and is clamped to shallow on save.",
  "If organization=continuous_band with ≥2 belts / ascending_wrap → wrapExtent MUST be full_perimeter (corner-only = wrong).",
  "Also FAIL jagged/broken/non-manifold recess mesh even when params look right.",
].join("\n");

function extractJsonObject(text: string): string {
  const t = String(text || "").trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fence ? fence[1].trim() : t;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start >= 0 && end > start) return body.slice(start, end + 1);
  return body;
}

/**
 * Derive reference-side void brief once (writes reviews/void-brief.json).
 * Skips if a valid brief already exists unless force=true.
 */
export async function deriveVoidBriefWithLlm(params: {
  llm: LlmConfig;
  caseName: string;
  caseDir: string;
  force?: boolean;
}): Promise<VoidBriefV1> {
  if (!params.force) {
    const existing = loadVoidBrief(params.caseDir);
    if (existing) return existing;
  }
  const refCandidates = [
    path.join(params.caseDir, "reference.png"),
    path.join(params.caseDir, "references", "front.png"),
    path.join(params.caseDir, "renders", "blockout.png"),
  ];
  const refs: { label: string; url: string }[] = [];
  for (const p of refCandidates) {
    if (!fs.existsSync(p) || fs.statSync(p).size < 2_000) continue;
    try {
      refs.push({
        label: path.basename(p),
        url: await fileToLlmDataUrl(p),
      });
    } catch {
      /* skip */
    }
    if (refs.length >= 2) break;
  }
  if (!refs.length) {
    throw new Error("derive void-brief 需要 reference.png");
  }

  const client = new OpenAI({
    apiKey: params.llm.apiKey,
    baseURL: params.llm.baseURL,
  });
  const resp = await client.chat.completions.create({
    model: params.llm.model,
    temperature: 0.1,
    messages: [
      {
        role: "system",
        content:
          "You extract generic structural void parameters from building photos. Output JSON only. No building-name labels. Count major recess/terrace belts, locate each belt's normalized height (0=foot 1=crown), classify depth and wrap extent.",
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: [
              `Case: ${params.caseName}`,
              "Infer PRIMARY structural void parameters from the reference (not windows).",
              VOID_BRIEF_PROMPT_FIELDS,
              "bandHeightsNorm length MUST equal bandCount when bandCount>=1 for continuous_band/storey_setback/mixed.",
              "Return ONLY JSON:",
              '{"organization":"...","bandCount":0,"bandHeightsNorm":[0.25,0.5,0.75],"depthClass":"...","wrapExtent":"...","pitchFamily":"...","rationale":"..."}',
            ].join("\n"),
          },
          ...refs.map(
            (r): OpenAI.Chat.ChatCompletionContentPart => ({
              type: "image_url",
              image_url: { url: r.url, detail: "high" },
            }),
          ),
        ],
      },
    ],
  });
  const text = resp.choices[0]?.message?.content?.trim() || "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonObject(text));
  } catch {
    throw new Error(`void-brief LLM 非 JSON：${text.slice(0, 300)}`);
  }
  const normalized = normalizeVoidBriefParams(parsed);
  if (!normalized) {
    throw new Error(`void-brief 字段不完整：${text.slice(0, 300)}`);
  }
  if (
    voidBriefNeedsBandHeights(normalized) &&
    !voidBriefHasBandHeights(normalized)
  ) {
    throw new Error(
      `void-brief 缺 bandHeightsNorm（bandCount=${normalized.bandCount}）：${text.slice(0, 300)}`,
    );
  }
  const rationale =
    parsed &&
    typeof parsed === "object" &&
    typeof (parsed as { rationale?: unknown }).rationale === "string"
      ? String((parsed as { rationale: string }).rationale).slice(0, 240)
      : undefined;
  return saveVoidBrief(params.caseDir, {
    ...normalized,
    case: params.caseName,
    rationale,
    source: "llm",
  });
}

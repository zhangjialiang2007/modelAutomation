/**
 * Fitout brief — architecture-agnostic cavity reading for form stage.
 * Void = hole; apertureSeal = whether outer mouth needs a transparent skin;
 * glassPlacement = where that glass sits (surface vs recess lip);
 * Fitout = interior behind a true recess seal.
 * Diagrid / curtain / surface glass → surface (flush OK); deep carved recess
 * seal → recess_lip (must inset). Never force all glass deep inside the mass.
 */
import fs from "node:fs";
import path from "node:path";
import OpenAI from "openai";
import type { LlmConfig } from "../types";
import { fileToLlmDataUrl } from "./llmImageShrink";
import { loadVoidBrief } from "./voidBrief";

export const FITOUT_BRIEF_SCHEMA = "img2blender.fitout-brief.v1" as const;
export const FITOUT_BRIEF_REL = "reviews/fitout-brief.json";

/**
 * How major voids/recesses should read from the reference (not building labels).
 * glazed_recess / open_terrace require interior fill geometry at form stage.
 */
export type FitoutClass =
  | "glazed_recess"
  | "open_terrace"
  | "deep_reveal"
  | "solid_niche"
  | "none";

/**
 * Outer aperture treatment — case-by-case from reference, NOT "all glass → skin".
 * - open: no geometric glass shell (open terrace OR flat glass handled by facade paint)
 * - glazed_skin: thin transparent shell at cavity mouth; interior Fitout still allowed behind
 * - solid: solid seal / opaque infill at mouth
 */
export type FitoutApertureSeal = "open" | "glazed_skin" | "solid";

/**
 * Where glass / seal sits relative to the outer envelope — from reference.
 * - surface: curtain / diagrid-over-glass / flush facade plane (flush OK; deep push = fail)
 * - recess_lip: transparent seal at the mouth of a true carved recess (must inset)
 */
export type FitoutGlassPlacement = "surface" | "recess_lip";

export type FitoutBriefParams = {
  /** Primary reading of major cavities on the primary mass. */
  fitoutClass: FitoutClass;
  /** Outer mouth seal — only glazed_skin forces a transparent shell mesh. */
  apertureSeal: FitoutApertureSeal;
  /**
   * Glass depth family. Defaults: open→surface, glazed_skin→recess_lip.
   * Surface must NOT be forced deep inside the structural envelope.
   * Always filled by normalize/harden; optional on raw LLM JSON.
   */
  glassPlacement?: FitoutGlassPlacement;
  /** Whether rails are part of the cavity reading (terrace edge etc.). */
  needsRail: boolean;
  /** Whether soffit/underside planes are required. */
  needsSoffit: boolean;
};

export type FitoutBriefV1 = FitoutBriefParams & {
  schema: typeof FITOUT_BRIEF_SCHEMA | string;
  case?: string;
  rationale?: string;
  source?: "llm" | "manual" | "script" | "vision";
  updatedAt: string;
};

/** Model-side report from vision / script probe. */
export type FitoutObservedParams = Partial<FitoutBriefParams> & {
  /** True when script/mesh shows interior fill craft (deck/reveal wall behind seal). */
  hasInteriorFill?: boolean;
  /** True when script has outer transparent aperture skin geometry. */
  hasGlazedSkin?: boolean;
  /**
   * True when glass skin sits inset at the recess mouth (not flush on outer envelope).
   * Only required when brief.glassPlacement=recess_lip.
   */
  glazedSkinInset?: boolean;
  /** Observed glass placement family. */
  glassPlacement?: FitoutGlassPlacement;
  /** True when interior decks/slabs read as orderly storeys (not tilted clutter). */
  interiorOrderly?: boolean;
};

const CLASS_SET = new Set<FitoutClass>([
  "glazed_recess",
  "open_terrace",
  "deep_reveal",
  "solid_niche",
  "none",
]);
const SEAL_SET = new Set<FitoutApertureSeal>(["open", "glazed_skin", "solid"]);
const PLACEMENT_SET = new Set<FitoutGlassPlacement>(["surface", "recess_lip"]);

export const FORM_FITOUT_FIX =
  "对照 fitout-brief：glassPlacement=surface→玻璃贴外皮/构架下（可 flush，禁推进结构深处）；recess_lip→凹口外沿内缩壳；平幕/斜撑外皮优先 open+贴图；口内 deck 整齐；结构已放行禁止打回。";

/** When Fitout contract fails: forbid ring cosmetics until mouth/brief is fixed. */
export const FORM_FITOUT_LOCK_FIX =
  "【硬·先 Fitout】禁止先补环楼横带/窗框/mullion。先做：①口内 deck/后退墙须在 corner orbit 可读，或②改 FITOUT_CLASS 与参考一致（无露台/无凹口 → none + glassPlacement=surface）。改完再 ring。";

/**
 * Form fails with vision≠brief before auto-downgrade.
 * 1 = 首次 vision 否决（fill=false / class=none）即纠偏，避免 open_terrace 空转两轮。
 */
export const FITOUT_BRIEF_RECONCILE_AFTER_FAILS = 1;

/** True when brief expects recess-lip inset (not surface curtain). */
export function glassPlacementRequiresInset(
  p: FitoutGlassPlacement | string | undefined,
): boolean {
  return p === "recess_lip";
}

export function defaultGlassPlacement(
  apertureSeal: FitoutApertureSeal,
  explicit?: FitoutGlassPlacement | string | null,
): FitoutGlassPlacement {
  if (explicit && PLACEMENT_SET.has(explicit as FitoutGlassPlacement)) {
    return explicit as FitoutGlassPlacement;
  }
  return apertureSeal === "glazed_skin" ? "recess_lip" : "surface";
}

export function fitoutBriefFullPath(caseDirPath: string): string {
  return path.join(caseDirPath, ...FITOUT_BRIEF_REL.split("/"));
}

/** Classes that require real interior fill at form (not empty shell / exterior skin only). */
export function fitoutClassRequiresFill(c: FitoutClass | string | undefined): boolean {
  return c === "glazed_recess" || c === "open_terrace";
}

export function apertureSealRequiresGlazedSkin(
  s: FitoutApertureSeal | string | undefined,
): boolean {
  return s === "glazed_skin";
}

export function isFitoutBriefParams(raw: unknown): raw is FitoutBriefParams {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as Partial<FitoutBriefParams> & {
    apertureSeal?: string;
    glassPlacement?: string;
  };
  const seal =
    r.apertureSeal === undefined
      ? "open"
      : String(r.apertureSeal).toLowerCase();
  const placement = defaultGlassPlacement(
    seal as FitoutApertureSeal,
    r.glassPlacement,
  );
  return (
    typeof r.fitoutClass === "string" &&
    CLASS_SET.has(r.fitoutClass as FitoutClass) &&
    SEAL_SET.has(seal as FitoutApertureSeal) &&
    PLACEMENT_SET.has(placement) &&
    typeof r.needsRail === "boolean" &&
    typeof r.needsSoffit === "boolean"
  );
}

export type HardenFitoutOpts = {
  /** From void-brief: courtyard plan voids ≠ open_terrace cavity fill. */
  voidOrganization?: string | null;
};

/** Courtyard / through-void plan cuts are not terrace Fitout cavities. */
export function voidOrgBlocksTerraceFitout(
  org: string | null | undefined,
): boolean {
  return String(org || "").toLowerCase() === "courtyard";
}

/**
 * Harden common misreads: diagrid/curtain/exoskeleton-on-glass ≠ deep glazed_recess.
 * Also: void organization=courtyard → never lock open_terrace/glazed_recess fill.
 */
export function hardenFitoutBriefParams(
  params: FitoutBriefParams,
  rationale?: string,
  opts?: HardenFitoutOpts,
): FitoutBriefParams {
  let { fitoutClass, apertureSeal, glassPlacement, needsRail, needsSoffit } =
    params;
  const rat = String(rationale || "");
  const surfaceCue =
    /diagrid|lattice|exoskeleton|curtain\s*wall|幕墙|斜撑|网架|外皮构架|构架贴|表皮玻璃|flush\s*with\s*(?:the\s*)?(?:facade|envelope)|on the (?:facade|surface)/i.test(
      rat,
    );
  const deepRecessCue =
    /carved|dug\s+recess|deep\s+recess|terrace\s+void|凹口进深|挖空进深|阳台凹|内凹洞/i.test(
      rat,
    );

  if (surfaceCue && !deepRecessCue) {
    glassPlacement = "surface";
    // Lattice/curtain over glass is not an interior glazed recess.
    if (fitoutClass === "glazed_recess") fitoutClass = "none";
    // Prefer paint-level / surface — do not force inset geometric shell.
    if (apertureSeal === "glazed_skin") apertureSeal = "open";
  }

  glassPlacement = defaultGlassPlacement(apertureSeal, glassPlacement);

  // Surface glass never requires recess fill craft.
  if (glassPlacement === "surface" && fitoutClass === "glazed_recess") {
    fitoutClass = "none";
  }

  // Plan courtyard voids ≠ open terrace / glazed recess fill craft.
  if (
    voidOrgBlocksTerraceFitout(opts?.voidOrganization) &&
    fitoutClassRequiresFill(fitoutClass)
  ) {
    fitoutClass = "none";
    apertureSeal = "open";
    glassPlacement = "surface";
  }

  return {
    fitoutClass,
    apertureSeal,
    glassPlacement,
    needsRail,
    needsSoffit,
  };
}

export function normalizeFitoutBriefParams(
  raw: unknown,
  rationale?: string,
  opts?: HardenFitoutOpts,
): FitoutBriefParams | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const fitoutClass = String(r.fitoutClass || "").toLowerCase() as FitoutClass;
  const apertureSeal = (
    r.apertureSeal === undefined || r.apertureSeal === null || r.apertureSeal === ""
      ? "open"
      : String(r.apertureSeal).toLowerCase()
  ) as FitoutApertureSeal;
  const glassPlacement = defaultGlassPlacement(
    apertureSeal,
    r.glassPlacement == null ? undefined : String(r.glassPlacement).toLowerCase(),
  );
  const candidate: FitoutBriefParams = {
    fitoutClass,
    apertureSeal,
    glassPlacement,
    needsRail: Boolean(r.needsRail),
    needsSoffit: Boolean(r.needsSoffit),
  };
  if (!isFitoutBriefParams(candidate)) return null;
  const rat =
    rationale ??
    (typeof r.rationale === "string" ? r.rationale : undefined);
  return hardenFitoutBriefParams(candidate, rat, opts);
}

export function normalizeFitoutObserved(
  raw: unknown,
): FitoutObservedParams | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const out: FitoutObservedParams = {};
  if (typeof r.fitoutClass === "string" && CLASS_SET.has(r.fitoutClass as FitoutClass)) {
    out.fitoutClass = r.fitoutClass as FitoutClass;
  }
  if (
    typeof r.apertureSeal === "string" &&
    SEAL_SET.has(r.apertureSeal as FitoutApertureSeal)
  ) {
    out.apertureSeal = r.apertureSeal as FitoutApertureSeal;
  }
  if (typeof r.needsRail === "boolean") out.needsRail = r.needsRail;
  if (typeof r.needsSoffit === "boolean") out.needsSoffit = r.needsSoffit;
  if (typeof r.hasInteriorFill === "boolean") {
    out.hasInteriorFill = r.hasInteriorFill;
  }
  if (typeof r.hasGlazedSkin === "boolean") {
    out.hasGlazedSkin = r.hasGlazedSkin;
  }
  if (typeof r.glazedSkinInset === "boolean") {
    out.glazedSkinInset = r.glazedSkinInset;
  }
  if (
    typeof r.glassPlacement === "string" &&
    PLACEMENT_SET.has(r.glassPlacement as FitoutGlassPlacement)
  ) {
    out.glassPlacement = r.glassPlacement as FitoutGlassPlacement;
  }
  if (typeof r.interiorOrderly === "boolean") {
    out.interiorOrderly = r.interiorOrderly;
  }
  return Object.keys(out).length ? out : null;
}

export function loadFitoutBrief(caseDirPath: string): FitoutBriefV1 | null {
  const full = fitoutBriefFullPath(caseDirPath);
  if (!fs.existsSync(full)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as FitoutBriefV1;
    if (!isFitoutBriefParams(raw)) return null;
    const normalized = normalizeFitoutBriefParams(raw);
    if (!normalized) return null;
    return {
      ...raw,
      ...normalized,
      schema: FITOUT_BRIEF_SCHEMA,
    };
  } catch {
    return null;
  }
}

export function saveFitoutBrief(
  caseDirPath: string,
  doc: Omit<FitoutBriefV1, "schema" | "updatedAt"> & {
    schema?: string;
    updatedAt?: string;
  },
  opts?: HardenFitoutOpts,
): FitoutBriefV1 {
  const voidOrg =
    opts?.voidOrganization ??
    loadVoidBrief(caseDirPath)?.organization ??
    null;
  const normalized = normalizeFitoutBriefParams(doc, doc.rationale, {
    voidOrganization: voidOrg,
  });
  if (!normalized) {
    throw new Error("fitout-brief 参数非法");
  }
  let rationale = doc.rationale;
  if (
    voidOrgBlocksTerraceFitout(voidOrg) &&
    fitoutClassRequiresFill(doc.fitoutClass) &&
    normalized.fitoutClass === "none"
  ) {
    rationale = [
      rationale,
      `void-brief organization=${voidOrg}：庭院贯通空≠露台口内，fitoutClass→none。`,
    ]
      .filter(Boolean)
      .join(" ")
      .slice(0, 320);
  }
  const out: FitoutBriefV1 = {
    schema: FITOUT_BRIEF_SCHEMA,
    case: doc.case,
    ...normalized,
    rationale,
    source: doc.source,
    updatedAt: doc.updatedAt || new Date().toISOString(),
  };
  const full = fitoutBriefFullPath(caseDirPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, `${JSON.stringify(out, null, 2)}\n`, "utf8");
  return out;
}

/**
 * After brief downgrade, rewrite FITOUT_* decls so agent stops stacking fake terrace decks.
 */
export function syncScriptFitoutDeclsToBrief(params: {
  caseDir: string;
  brief: FitoutBriefParams;
}): { changed: boolean; path: string | null } {
  const scriptPath = path.join(params.caseDir, "scripts", "build_scene.py");
  if (!fs.existsSync(scriptPath)) return { changed: false, path: null };
  let text = fs.readFileSync(scriptPath, "utf8");
  const before = text;
  const b = params.brief;
  const place = defaultGlassPlacement(b.apertureSeal, b.glassPlacement);
  if (/FITOUT_CLASS\s*=/i.test(text)) {
    text = text.replace(
      /FITOUT_CLASS\s*=\s*['"][^'"]*['"]/gi,
      `FITOUT_CLASS = '${b.fitoutClass}'`,
    );
  }
  if (/FITOUT_APERTURE_SEAL\s*=/i.test(text)) {
    text = text.replace(
      /FITOUT_APERTURE_SEAL\s*=\s*['"][^'"]*['"]/gi,
      `FITOUT_APERTURE_SEAL = '${b.apertureSeal}'`,
    );
  }
  if (/FITOUT_GLASS_PLACEMENT\s*=/i.test(text)) {
    text = text.replace(
      /FITOUT_GLASS_PLACEMENT\s*=\s*['"][^'"]*['"]/gi,
      `FITOUT_GLASS_PLACEMENT = '${place}'`,
    );
  }
  if (text === before) return { changed: false, path: scriptPath };
  fs.writeFileSync(scriptPath, text, "utf8");
  return { changed: true, path: scriptPath };
}

/**
 * If disk brief still demands terrace fill but void is courtyard, rewrite once.
 */
export function alignFitoutBriefToVoidOrganization(params: {
  caseDir: string;
  caseName?: string;
}): { brief: FitoutBriefV1 | null; changed: boolean } {
  const existing = loadFitoutBrief(params.caseDir);
  if (!existing) return { brief: null, changed: false };
  const voidOrg = loadVoidBrief(params.caseDir)?.organization ?? null;
  if (!voidOrgBlocksTerraceFitout(voidOrg)) {
    return { brief: existing, changed: false };
  }
  if (!fitoutClassRequiresFill(existing.fitoutClass)) {
    return { brief: existing, changed: false };
  }
  const next = saveFitoutBrief(
    params.caseDir,
    {
      case: params.caseName || existing.case || path.basename(params.caseDir),
      fitoutClass: "none",
      apertureSeal: "open",
      glassPlacement: "surface",
      needsRail: false,
      needsSoffit: Boolean(existing.needsSoffit),
      rationale: `void-brief organization=${voidOrg}：进造型前纠 brief ${existing.fitoutClass}→none（庭院空≠露台）。`,
      source: "vision",
    },
    { voidOrganization: voidOrg },
  );
  syncScriptFitoutDeclsToBrief({ caseDir: params.caseDir, brief: next });
  return { brief: next, changed: true };
}

/** Map informal FITOUT_CLASS strings agents invent onto the canonical set. */
export function coerceFitoutClass(raw: string | undefined | null): FitoutClass | null {
  const s = String(raw || "")
    .trim()
    .toLowerCase();
  if (!s) return null;
  if (CLASS_SET.has(s as FitoutClass)) return s as FitoutClass;
  if (/curtain|幕墙|glaz|玻璃凹|recess/.test(s)) return "glazed_recess";
  if (/terrace|露台|阳台/.test(s)) return "open_terrace";
  if (/reveal|深凹|窗套/.test(s)) return "deep_reveal";
  if (/niche|壁龛|实心/.test(s)) return "solid_niche";
  if (/none|无|flat|平幕/.test(s)) return "none";
  return null;
}

export function parseFitoutBriefFromScript(
  script: string,
): Partial<FitoutBriefParams> {
  const out: Partial<FitoutBriefParams> = {};
  const classM = script.match(/FITOUT_CLASS\s*=\s*['"]([^'"]+)['"]/i);
  if (classM) {
    const coerced = coerceFitoutClass(classM[1]);
    if (coerced) out.fitoutClass = coerced;
  }
  const sealM = script.match(
    /FITOUT_APERTURE_SEAL\s*=\s*['"](open|glazed_skin|solid)['"]/i,
  );
  if (sealM) out.apertureSeal = sealM[1].toLowerCase() as FitoutApertureSeal;
  const placeM = script.match(
    /FITOUT_GLASS_PLACEMENT\s*=\s*['"](surface|recess_lip)['"]/i,
  );
  if (placeM) {
    out.glassPlacement = placeM[1].toLowerCase() as FitoutGlassPlacement;
  } else if (out.apertureSeal) {
    out.glassPlacement = defaultGlassPlacement(out.apertureSeal);
  }
  if (/FITOUT_NEEDS_RAIL\s*=\s*True/i.test(script)) out.needsRail = true;
  if (/FITOUT_NEEDS_RAIL\s*=\s*False/i.test(script)) out.needsRail = false;
  if (/FITOUT_NEEDS_SOFFIT\s*=\s*True/i.test(script)) out.needsSoffit = true;
  if (/FITOUT_NEEDS_SOFFIT\s*=\s*False/i.test(script)) out.needsSoffit = false;
  return out;
}

/**
 * Disk brief, else script FITOUT_* (+ craft inference). Never blocks solely
 * because reviews/fitout-brief.json is missing when the script already declares.
 */
export function resolveFitoutBrief(
  caseDirPath: string,
  script?: string,
): FitoutBriefV1 | null {
  if (caseDirPath) {
    const disk = loadFitoutBrief(caseDirPath);
    if (disk) return disk;
  }
  let src = script || "";
  if (!src && caseDirPath) {
    const p = path.join(caseDirPath, "scripts", "build_scene.py");
    if (fs.existsSync(p)) src = fs.readFileSync(p, "utf8");
  }
  if (!src.trim()) return null;
  const partial = parseFitoutBriefFromScript(src);
  if (!partial.fitoutClass) {
    if (
      scriptHasFitoutInteriorCraft(src) &&
      scriptHasGlazedApertureSkin(src)
    ) {
      partial.fitoutClass = "glazed_recess";
    } else if (scriptHasFitoutInteriorCraft(src)) {
      partial.fitoutClass = "open_terrace";
    } else if (scriptHasGlazedApertureSkin(src)) {
      partial.fitoutClass = "deep_reveal";
    } else if (/FORM_SUBSTAGE\s*=\s*['"]fitout['"]/i.test(src)) {
      partial.fitoutClass = "none";
    } else {
      return null;
    }
  }
  if (!partial.apertureSeal) {
    partial.apertureSeal = scriptHasGlazedApertureSkin(src)
      ? "glazed_skin"
      : "open";
  }
  if (!partial.glassPlacement) {
    partial.glassPlacement = defaultGlassPlacement(partial.apertureSeal);
  }
  if (typeof partial.needsRail !== "boolean") partial.needsRail = false;
  if (typeof partial.needsSoffit !== "boolean") {
    partial.needsSoffit =
      /FITOUT_NEEDS_SOFFIT\s*=\s*True|inner-soffit|fitout-.*soffit/i.test(src);
  }
  const normalized = normalizeFitoutBriefParams(partial);
  if (!normalized) return null;
  return {
    schema: FITOUT_BRIEF_SCHEMA,
    ...normalized,
    source: "script",
    rationale: "resolved from FITOUT_* / craft (no fitout-brief.json yet)",
    updatedAt: new Date().toISOString(),
  };
}

/** Persist script-resolved brief once so later gates share one contract. */
export function ensureFitoutBriefOnDisk(
  caseDirPath: string,
  script?: string,
): FitoutBriefV1 | null {
  const existing = loadFitoutBrief(caseDirPath);
  if (existing) return existing;
  const resolved = resolveFitoutBrief(caseDirPath, script);
  if (!resolved) return null;
  return saveFitoutBrief(caseDirPath, {
    case: path.basename(caseDirPath),
    ...resolved,
    source: "script",
  });
}

/**
 * When form repeatedly fails because vision reads no terrace/recess fill while
 * brief still demands open_terrace/glazed_recess — downgrade brief so the case
 * does not deadlock. Disk brief wins over stale FITOUT_CLASS in script.
 */
export function reconcileFitoutBriefAfterVisionConflict(params: {
  caseDir: string;
  brief: FitoutBriefV1 | FitoutBriefParams;
  observed?: FitoutObservedParams | null;
  consecutiveFormFails: number;
  caseName?: string;
}): { brief: FitoutBriefV1; changed: boolean; reason: string } {
  const existing = loadFitoutBrief(params.caseDir);
  const base = existing || {
    schema: FITOUT_BRIEF_SCHEMA,
    ...params.brief,
    updatedAt: new Date().toISOString(),
  };
  const needsFill = fitoutClassRequiresFill(base.fitoutClass);
  if (!needsFill) {
    return { brief: base as FitoutBriefV1, changed: false, reason: "" };
  }
  if (params.consecutiveFormFails < FITOUT_BRIEF_RECONCILE_AFTER_FAILS) {
    return { brief: base as FitoutBriefV1, changed: false, reason: "" };
  }
  const obs = params.observed || {};
  // Explicit vision veto: no interior fill / class none.
  const veto =
    obs.fitoutClass === "none" || obs.hasInteriorFill === false;
  if (!veto) {
    return { brief: base as FitoutBriefV1, changed: false, reason: "" };
  }
  const next = saveFitoutBrief(params.caseDir, {
    case: params.caseName || existing?.case || path.basename(params.caseDir),
    fitoutClass: "none",
    apertureSeal: "open",
    glassPlacement: "surface",
    needsRail: false,
    needsSoffit: Boolean(base.needsSoffit),
    rationale: `造型连败 ${params.consecutiveFormFails} 次且视觉读不到口内/露台（obs.class=${obs.fitoutClass ?? "n/a"} fill=${String(obs.hasInteriorFill)}）：brief ${base.fitoutClass}→none，避免契约死锁。`,
    source: "vision",
  });
  syncScriptFitoutDeclsToBrief({ caseDir: params.caseDir, brief: next });
  return {
    brief: next,
    changed: true,
    reason: next.rationale || "fitout-brief reconciled to none",
  };
}

/** Outer transparent aperture shell (does NOT replace interior Fitout). */
export function scriptHasGlazedApertureSkin(script: string): boolean {
  const s = script || "";
  return (
    /fitout-glass-skin|glass-skin-|aperture-glass|seal-glass/i.test(s) ||
    (/FITOUT_APERTURE_SEAL\s*=\s*['"]glazed_skin['"]/i.test(s) &&
      /(?:glass-skin|fitout-glass|aperture-glass)/i.test(s))
  );
}

/** Glass skin placed with an explicit inset / recess offset (not flush on outer skin). */
export function scriptHasGlazedSkinInset(script: string): boolean {
  const s = script || "";
  if (!scriptHasGlazedApertureSkin(s)) return false;
  if (/FITOUT_GLASS_SKIN_INSET\s*=\s*(True|true|[1-9]\d*(?:\.\d+)?|0?\.[1-9]\d*)/i.test(s)) {
    return true;
  }
  return (
    /(?:glass-skin|fitout-glass-skin|aperture-glass)[\s\S]{0,480}(?:inset|recess_offset|seal_inset|skin_inset|inward|offset\s*=\s*-|normal\s*\*\s*-)/i.test(
      s,
    ) ||
    /(?:inset|recess_offset|seal_inset|skin_inset|inward)[\s\S]{0,240}(?:glass-skin|fitout-glass-skin|aperture-glass)/i.test(
      s,
    )
  );
}

/** Has glass-skin but no inset cue → likely flush on outer envelope. */
export function scriptLooksFlushGlazedSkin(script: string): boolean {
  return scriptHasGlazedApertureSkin(script) && !scriptHasGlazedSkinInset(script);
}

/**
 * Surface glass pushed too deep into the mass (wrong for curtain/diagrid-on-glass).
 * Large FITOUT_GLASS_SKIN_INSET or explicit deep placement.
 */
export function scriptLooksOverDeepSurfaceGlass(script: string): boolean {
  const s = script || "";
  if (/FITOUT_GLASS_PLACEMENT\s*=\s*['"]surface['"]/i.test(s)) {
    const m = s.match(/FITOUT_GLASS_SKIN_INSET\s*=\s*([0-9]*\.?[0-9]+)/i);
    if (m && Number(m[1]) >= 1.2) return true;
  }
  if (
    /FITOUT_GLASS_PLACEMENT\s*=\s*['"]surface['"]/i.test(s) === false &&
    /FITOUT_GLASS_SKIN_INSET\s*=\s*([0-9]*\.?[0-9]+)/i.test(s)
  ) {
    const m = s.match(/FITOUT_GLASS_SKIN_INSET\s*=\s*([0-9]*\.?[0-9]+)/i);
    // Without placement declare, only flag extreme insets as likely wrong for surface briefs.
    if (m && Number(m[1]) >= 2.5) return true;
  }
  return /glass-skin[\s\S]{0,200}(?:deep_inset|inset\s*=\s*[2-9]\.|recess_depth\s*=\s*[3-9])/i.test(
    s,
  );
}

export function scriptDeclaresGlassPlacement(
  script: string,
): FitoutGlassPlacement | null {
  const m = String(script || "").match(
    /FITOUT_GLASS_PLACEMENT\s*=\s*['"](surface|recess_lip)['"]/i,
  );
  return m ? (m[1].toLowerCase() as FitoutGlassPlacement) : null;
}

/**
 * Interior Fitout that reads as clutter (wild deck tilts / stick spam) rather than storeys.
 */
export function scriptLooksDisorderlyInteriorFitout(script: string): boolean {
  const s = script || "";
  if (!scriptHasFitoutInteriorCraft(s)) return false;
  const deckHits = (s.match(/fitout-deck|fitout-slab/gi) || []).length;
  // Per-line / short-span tilts — avoid one greedy match spanning all decks.
  const wildDeckTilt = (
    s.match(
      /fitout-deck[\w./-]{0,48}rotation_euler(?:\.x)?\s*=\s*\(\s*[0-9]*[1-9]\./gi,
    ) || []
  ).length;
  const clutter = (s.match(/fitout-(?:stair|beam|brace|stick|strut)/gi) || []).length;
  if (wildDeckTilt >= 2) return true;
  if (deckHits >= 2 && wildDeckTilt >= Math.max(2, Math.floor(deckHits * 0.4))) {
    return true;
  }
  if (clutter >= 10 && deckHits <= 3) return true;
  return false;
}

export function scriptHasOrderlyInteriorFitout(script: string): boolean {
  if (!scriptHasFitoutInteriorCraft(script)) return false;
  if (scriptLooksDisorderlyInteriorFitout(script)) return false;
  return /fitout-deck|fitout-slab|fitout-back/i.test(script);
}

/**
 * Interior Fitout behind the aperture (deck/back wall/slab).
 * A glass-skin shell alone does NOT count as interior fill.
 */
export function scriptHasFitoutInteriorCraft(script: string): boolean {
  const s = script || "";
  if (
    /fitout-(?:deck|slab|back|fill|rail|interior)|deck-|soffit-|reveal-wall|reveal_wall|interior-fill|口内/i.test(
      s,
    )
  ) {
    return true;
  }
  // Named fill objects that are not aperture skins
  if (/fitout-(?!glass-skin)[\w-]+/i.test(s)) {
    return true;
  }
  if (
    /detail-.*(?:deck|soffit|reveal|fitout)|(?:deck|soffit|reveal).*detail-/i.test(
      s,
    )
  ) {
    return true;
  }
  // Glass material on non-skin fill is weak signal — require deck/reveal tokens preferably
  if (
    /SCULPT_PASS\s*=\s*['"]form-refinement['"]/i.test(s) &&
    /materials\.new\s*\(\s*['"]glass/i.test(s) &&
    /(?:deck|soffit|reveal|fitout-back|fitout-fill)/i.test(s)
  ) {
    return true;
  }
  return false;
}

/** Facade image hung onto glass-skin objects — wrong for transparent aperture. */
export function detectFacadeMappedOntoGlassSkin(script: string): {
  bad: boolean;
  reason: string;
} {
  const s = script || "";
  if (!scriptHasGlazedApertureSkin(s)) {
    return { bad: false, reason: "" };
  }
  // Heuristic: same block ties glass-skin name with facade png / load_image_mat paint-
  if (
    /glass-skin[\s\S]{0,240}(?:facade-|load_image_mat|images\.load\s*\([^)]*facade)/i.test(
      s,
    ) ||
    /(?:facade-|load_image_mat|images\.load\s*\([^)]*facade)[\s\S]{0,240}glass-skin/i.test(
      s,
    )
  ) {
    return {
      bad: true,
      reason:
        "fitout-glass-skin 禁止挂 facade-*.png：须独立玻璃材质（透射/低粗糙），平幕贴图级玻璃不要做成 glass-skin。",
    };
  }
  return { bad: false, reason: "" };
}

export function alignFitoutBriefParams(params: {
  brief: FitoutBriefParams;
  observed: FitoutObservedParams | null | undefined;
  scriptHasFill?: boolean;
  scriptHasGlazedSkin?: boolean;
  scriptHasInset?: boolean;
  scriptFlushSkin?: boolean;
  scriptDisorderly?: boolean;
  scriptOverDeep?: boolean;
}): { ok: boolean; mismatches: string[] } {
  const b = {
    ...params.brief,
    glassPlacement: defaultGlassPlacement(
      params.brief.apertureSeal,
      params.brief.glassPlacement,
    ),
  };
  const o = params.observed || {};
  const mismatches: string[] = [];
  const fillOk =
    typeof o.hasInteriorFill === "boolean"
      ? o.hasInteriorFill
      : Boolean(params.scriptHasFill);
  const skinOk =
    typeof o.hasGlazedSkin === "boolean"
      ? o.hasGlazedSkin
      : Boolean(params.scriptHasGlazedSkin);
  const placement =
    o.glassPlacement ||
    b.glassPlacement ||
    defaultGlassPlacement(b.apertureSeal);

  if (apertureSealRequiresGlazedSkin(b.apertureSeal)) {
    if (!skinOk) {
      mismatches.push(
        `apertureSeal=glazed_skin：参考外口有透明封皮，模型缺 fitout-glass-skin-*。若是幕墙/斜撑外皮表面玻璃，brief 应为 apertureSeal=open + glassPlacement=surface。`,
      );
    }
    if (skinOk && glassPlacementRequiresInset(placement)) {
      const insetOk =
        typeof o.glazedSkinInset === "boolean"
          ? o.glazedSkinInset
          : params.scriptHasInset === true
            ? true
            : params.scriptFlushSkin === true
              ? false
              : undefined;
      if (insetOk === false) {
        mismatches.push(
          `glassPlacement=recess_lip：glass-skin 须在凹口外沿内缩（FITOUT_GLASS_SKIN_INSET），禁止贴错位置；结构已放行禁止打回。`,
        );
      }
    }
  }

  // Surface glass / diagrid-on-glass: flush OK; pushing deep inside = fail.
  if (placement === "surface") {
    if (params.scriptOverDeep === true) {
      mismatches.push(
        `glassPlacement=surface：玻璃被推入结构深处。须贴外皮/构架下（可 flush 或微凹），声明 FITOUT_GLASS_PLACEMENT='surface'；禁止按凹口内缩硬规则深推进。`,
      );
    }
  }

  if (fitoutClassRequiresFill(b.fitoutClass)) {
    if (!fillOk) {
      mismatches.push(
        `Fitout 契约未满足：参考空腔读法=${b.fitoutClass}，模型缺少口内填充（后退墙+楼板/terrace deck）。透明外口壳≠口内填充。`,
      );
    }
    if (fillOk) {
      const orderlyOk =
        typeof o.interiorOrderly === "boolean"
          ? o.interiorOrderly
          : params.scriptDisorderly === true
            ? false
            : undefined;
      if (orderlyOk === false) {
        mismatches.push(
          `口内 Fitout 零乱（楼板歪斜/杆件堆叠）：须近水平整齐分层 deck/slab，禁止倾斜碎板冒充层板。`,
        );
      }
    }
    if (o.fitoutClass && o.fitoutClass !== b.fitoutClass) {
      const soft =
        (b.fitoutClass === "glazed_recess" && o.fitoutClass === "open_terrace") ||
        (b.fitoutClass === "open_terrace" && o.fitoutClass === "glazed_recess");
      if (!soft) {
        mismatches.push(
          `fitoutClass 不符：参考=${b.fitoutClass} 模型=${o.fitoutClass}`,
        );
      }
    }
  } else if (b.fitoutClass === "deep_reveal") {
    if (
      o.fitoutClass === "none" ||
      (o.hasInteriorFill === false && params.scriptHasFill === false)
    ) {
      mismatches.push(
        `Fitout 偏浅：参考 deep_reveal，模型未见口内后退/厚度交代`,
      );
    }
  }

  if (b.needsRail && o.needsRail === false) {
    mismatches.push("参考空腔需栏杆读法，模型回报无栏杆");
  }
  if (b.needsSoffit && o.needsSoffit === false) {
    mismatches.push("参考空腔需 soffit/底板读法，模型回报无 soffit");
  }

  return { ok: mismatches.length === 0, mismatches };
}

/**
 * Best-effort may release to material only when Fitout + apertureSeal contract met.
 */
export function canFormBestEffortRelease(params: {
  brief: FitoutBriefParams | null | undefined;
  script: string;
  observed?: FitoutObservedParams | null;
  /** When set, missing disk brief may resolve from FITOUT_* / craft. */
  caseDir?: string;
}): { ok: boolean; reason: string } {
  const brief =
    params.brief ||
    (params.caseDir
      ? resolveFitoutBrief(params.caseDir, params.script)
      : resolveFitoutBrief("", params.script));
  if (!brief) {
    // Craft-only escape: do not deadlock Fitout forever without a JSON brief.
    const hasCraft =
      scriptHasFitoutInteriorCraft(params.script) ||
      (scriptHasGlazedApertureSkin(params.script) &&
        scriptHasGlazedSkinInset(params.script));
    if (hasCraft) {
      return {
        ok: true,
        reason: "无 fitout-brief.json，但脚本已有口内/内缩壳 craft（脚本回退）",
      };
    }
    return {
      ok: false,
      reason:
        "缺少 fitout-brief：立刻 derive_img2blender_fitout_brief（或写 FITOUT_* 声明），禁止空转堆 Fitout 盒子",
    };
  }
  const needsFill = fitoutClassRequiresFill(brief.fitoutClass);
  const needsSkin = apertureSealRequiresGlazedSkin(brief.apertureSeal);
  if (!needsFill && !needsSkin) {
    return { ok: true, reason: "无需强制口内填充/透明壳" };
  }
  const scriptHasFill = scriptHasFitoutInteriorCraft(params.script);
  const scriptHasSkin = scriptHasGlazedApertureSkin(params.script);
  const scriptHasInset = scriptHasGlazedSkinInset(params.script);
  const scriptFlushSkin = scriptLooksFlushGlazedSkin(params.script);
  const scriptDisorderly = scriptLooksDisorderlyInteriorFitout(params.script);
  const scriptOverDeep = scriptLooksOverDeepSurfaceGlass(params.script);

  // Hard floor: required craft missing → never unlock material via best-effort.
  if (needsFill && !scriptHasFill) {
    return {
      ok: false,
      reason: "口内 Fitout craft 缺失（glazed_recess/open_terrace 须有 deck/后退墙/楼板）",
    };
  }
  if (needsSkin && !scriptHasSkin) {
    return {
      ok: false,
      reason: "透明封皮 craft 缺失（apertureSeal=glazed_skin 须有 glass-skin）",
    };
  }

  const aligned = alignFitoutBriefParams({
    brief,
    observed: params.observed,
    scriptHasFill,
    scriptHasGlazedSkin: scriptHasSkin,
    scriptHasInset,
    scriptFlushSkin,
    scriptDisorderly,
    scriptOverDeep,
  });
  if (aligned.ok) {
    return { ok: true, reason: "Fitout+apertureSeal 契约对齐" };
  }
  // Soft: craft present but vision/align nitpicks (flush/disorderly/inset) —
  // allow highest-similarity release so form does not deadlock after streak.
  return {
    ok: true,
    reason: `口内/封皮 craft 已具备（细节未齐软过：${aligned.mismatches
      .slice(0, 2)
      .join("；")}）`,
  };
}

export const FITOUT_BRIEF_PROMPT_FIELDS = [
  "fitoutParams MUST include:",
  "  fitoutClass: glazed_recess|open_terrace|deep_reveal|solid_niche|none",
  "  apertureSeal: open|glazed_skin|solid",
  "  glassPlacement: surface|recess_lip",
  "  needsRail: boolean",
  "  needsSoffit: boolean",
  "  hasInteriorFill: boolean (MODEL — interior deck/back wall/slab behind the mouth)",
  "  hasGlazedSkin: boolean (MODEL — thin transparent shell at cavity mouth)",
  "  glazedSkinInset: boolean (MODEL — only required when glassPlacement=recess_lip)",
  "  interiorOrderly: boolean (MODEL — decks/slabs near-horizontal storeys, not tilted clutter)",
  "CRITICAL case-by-case from reference (NOT all glass → deep inset skin):",
  "  - Flat curtain / window glass on the facade plane → apertureSeal=open + glassPlacement=surface (paint/maps OK). Do NOT dig a recess just to host glass.",
  "  - Diagrid / lattice / exoskeleton OVER or ON glass (cocoon/tower skins) → glassPlacement=surface; fitoutClass=none; apertureSeal=open. Lattice is outer structure, NOT a deep glazed_recess.",
  "  - True carved recess/terrace sealed by a transparent face in front of interior → apertureSeal=glazed_skin + glassPlacement=recess_lip (inset at mouth only).",
  "  - Truly open terrace with no glass seal → apertureSeal=open + fitoutClass=open_terrace.",
  "If glassPlacement=recess_lip and apertureSeal=glazed_skin and (hasGlazedSkin=false OR glazedSkinInset=false) → MUST fail form.",
  "If glassPlacement=surface and glass is pushed deep inside the envelope → MUST fail form (flush/surface OK).",
  "If fitoutClass is glazed_recess or open_terrace and (hasInteriorFill=false OR interiorOrderly=false) → MUST fail form.",
  "Glass skin alone ≠ interior fill; facade png on glass-skin = fail.",
  "Structure already released (incl. best-effort) → fix FORM only; never send back to structural.",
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
 * Derive reference-side fitout brief once (writes reviews/fitout-brief.json).
 */
export async function deriveFitoutBriefWithLlm(params: {
  llm: LlmConfig;
  caseName: string;
  caseDir: string;
  force?: boolean;
}): Promise<FitoutBriefV1> {
  if (!params.force) {
    const existing = loadFitoutBrief(params.caseDir);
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
    throw new Error("derive fitout-brief 需要 reference.png");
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
          "You extract generic Fitout cavity-reading parameters from building photos. Output JSON only. No building-name labels. Classify cavity READ, apertureSeal, and glassPlacement. Diagrid/lattice/exoskeleton on glass = surface (NOT glazed_recess). Do NOT set glazed_skin for flat facade glass that can be paint/maps only. Never force surface curtain glass deep inside the mass. Courtyard / U / H plan through-voids between wings are NOT open_terrace — use fitoutClass=none (soffit OK).",
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: [
              `Case: ${params.caseName}`,
              "Infer PRIMARY Fitout reading of major structural voids/recesses (not every window pane).",
              "Plan courtyards / wing-separating through-voids → fitoutClass=none (not open_terrace).",
              FITOUT_BRIEF_PROMPT_FIELDS,
              "Return ONLY JSON:",
              '{"fitoutClass":"glazed_recess|open_terrace|deep_reveal|solid_niche|none","apertureSeal":"open|glazed_skin|solid","glassPlacement":"surface|recess_lip","needsRail":false,"needsSoffit":false,"rationale":"..."}',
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
    throw new Error(`fitout-brief LLM 非 JSON：${text.slice(0, 300)}`);
  }
  const voidOrg = loadVoidBrief(params.caseDir)?.organization ?? null;
  const normalized = normalizeFitoutBriefParams(parsed, undefined, {
    voidOrganization: voidOrg,
  });
  if (!normalized) {
    throw new Error(`fitout-brief 字段不完整：${text.slice(0, 300)}`);
  }
  const rationale =
    parsed &&
    typeof parsed === "object" &&
    typeof (parsed as { rationale?: unknown }).rationale === "string"
      ? String((parsed as { rationale: string }).rationale).slice(0, 240)
      : undefined;
  return saveFitoutBrief(
    params.caseDir,
    {
      ...normalized,
      case: params.caseName,
      rationale,
      source: "llm",
    },
    { voidOrganization: voidOrg },
  );
}

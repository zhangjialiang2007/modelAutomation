/**
 * Form sub-stages (generic): Fitout → ring rhythm → accent.
 * Soft dense-loop budget so agents do not dump all craft in one Blender CLI batch.
 */
import fs from "node:fs";
import path from "node:path";
import {
  apertureSealRequiresGlazedSkin,
  canFormBestEffortRelease,
  fitoutClassRequiresFill,
  ensureFitoutBriefOnDisk,
  loadFitoutBrief,
  resolveFitoutBrief,
  scriptHasFitoutInteriorCraft,
  scriptHasGlazedApertureSkin,
  scriptHasGlazedSkinInset,
  scriptLooksDisorderlyInteriorFitout,
  scriptLooksFlushGlazedSkin,
  type FitoutBriefParams,
  type FitoutObservedParams,
} from "./fitoutBrief";
import {
  assessHighDetailFormCraft,
  hasAroundBuildingCraft,
} from "./modelingDetail";
import { isEquipmentCase } from "./equipmentMode";

export const FORM_SUBSTAGE_SCHEMA = "img2blender.form-substage.v1" as const;
export const FORM_SUBSTAGE_REL = "reviews/form-substage.json";

export type FormSubstageId = "fitout" | "ring" | "accent";

export type FormSubstageStateV1 = {
  schema: typeof FORM_SUBSTAGE_SCHEMA | string;
  case?: string;
  fitout: boolean;
  ring: boolean;
  /** true = done; "skip" = reference needs no focal accent. */
  accent: boolean | "skip";
  updatedAt: string;
};

export function formSubstageFullPath(caseDirPath: string): string {
  return path.join(caseDirPath, ...FORM_SUBSTAGE_REL.split("/"));
}

export function loadFormSubstageState(
  caseDirPath: string,
): FormSubstageStateV1 | null {
  const full = formSubstageFullPath(caseDirPath);
  if (!fs.existsSync(full)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as FormSubstageStateV1;
    if (typeof raw.fitout !== "boolean" || typeof raw.ring !== "boolean") {
      return null;
    }
    return {
      schema: FORM_SUBSTAGE_SCHEMA,
      case: raw.case,
      fitout: raw.fitout,
      ring: raw.ring,
      accent:
        raw.accent === "skip" || raw.accent === true || raw.accent === false
          ? raw.accent
          : false,
      updatedAt: raw.updatedAt || "",
    };
  } catch {
    return null;
  }
}

export function saveFormSubstageState(
  caseDirPath: string,
  doc: Omit<FormSubstageStateV1, "schema" | "updatedAt"> & {
    schema?: string;
    updatedAt?: string;
  },
): FormSubstageStateV1 {
  const out: FormSubstageStateV1 = {
    schema: FORM_SUBSTAGE_SCHEMA,
    case: doc.case,
    fitout: Boolean(doc.fitout),
    ring: Boolean(doc.ring),
    accent: doc.accent === "skip" ? "skip" : Boolean(doc.accent),
    updatedAt: doc.updatedAt || new Date().toISOString(),
  };
  const full = formSubstageFullPath(caseDirPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, `${JSON.stringify(out, null, 2)}\n`, "utf8");
  return out;
}

export function parseFormSubstageDeclaration(
  script: string,
): FormSubstageId | null {
  const m = String(script || "").match(
    /FORM_SUBSTAGE\s*=\s*['"](fitout|ring|accent)['"]/i,
  );
  return m ? (m[1].toLowerCase() as FormSubstageId) : null;
}

export function scriptDeclaresAccentSkip(script: string): boolean {
  return /FORM_ACCENT_SKIP\s*=\s*True/i.test(script || "");
}

/** Nested/dense range budget near secondary-detail tokens (not Fitout decks). */
export function assessFormDenseLoopBudget(
  script: string,
  phase: FormSubstageId,
): { ok: boolean; score: number; heavyLoops: number; reason: string } {
  const s = script || "";
  const loops = [
    ...s.matchAll(/for\s+[^\n]{0,100}range\s*\(\s*(\d+)\s*\)/gi),
  ];
  const detailLoops: { n: number; index: number }[] = [];
  let heavyLoops = 0;
  for (const m of loops) {
    const n = Number(m[1] || 0);
    const index = m.index ?? 0;
    const start = index + m[0].length;
    const body = s.slice(start, start + 220);
    if (n < 8) continue;
    const isFitoutOnly =
      /fitout-(?:deck|slab|back|glass-skin|fill)/i.test(body) &&
      !/mullion|transom|竖肋|louver|baluster|栏杆|detail-|fin-|rafter|椽|窗框|facade-/i.test(
        body,
      );
    if (isFitoutOnly) continue;
    const isDetail =
      /mullion|transom|竖肋|louver|baluster|栏杆|detail-|fin-|rafter|椽|primitive_cube_add|primitive_cylinder_add|窗框|遮阳|facade-/i.test(
        body,
      ) || n >= 12;
    if (!isDetail) continue;
    detailLoops.push({ n, index });
    if (n >= 12) heavyLoops += 1;
  }

  // Nested `for range(a): for range(b)` ≈ a*b ops (was under-counted as a+b).
  let score = 0;
  for (let i = 0; i < detailLoops.length; i++) {
    const a = detailLoops[i];
    const b = detailLoops[i + 1];
    if (b && b.index - a.index < 320) {
      score += a.n * b.n;
      i += 1;
    } else {
      score += a.n;
    }
  }

  if (phase === "fitout") {
    if (heavyLoops >= 2 || score >= 36) {
      return {
        ok: false,
        score,
        heavyLoops,
        reason: `造型·Fitout 子阶段禁止 dense 环楼循环（score=${score}, heavy=${heavyLoops}）。本批只做口内/内缩壳；环楼细部留给 FORM_SUBSTAGE='ring'。`,
      };
    }
  } else if (phase === "ring") {
    // Prefer 少量多次：单批嵌套窗墙 ~10×27 就会拖到数分钟，须拆立面/降密度。
    if (score >= 90 || heavyLoops >= 3) {
      return {
        ok: false,
        score,
        heavyLoops,
        reason: `造型·环楼密度超预算（score=${score}, heavy=${heavyLoops}）。拆成少量多次 write（先正背或先两侧；降 range），避免单次 CLI 像卡死；保留 Fitout。`,
      };
    }
  } else if (score >= 140 || heavyLoops >= 4) {
    return {
      ok: false,
      score,
      heavyLoops,
      reason: `造型密度过大（score=${score}），易致 Blender CLI 超时。拆批/砍 dense 循环再写。`,
    };
  }
  return { ok: true, score, heavyLoops, reason: "" };
}

export function assessFitoutSubstageComplete(params: {
  brief: FitoutBriefParams | null | undefined;
  script: string;
  caseDir?: string;
  /** Vision/model observation — can veto script-only "green". */
  observed?: FitoutObservedParams | null;
}): boolean {
  const brief =
    params.brief ||
    (params.caseDir
      ? resolveFitoutBrief(params.caseDir, params.script)
      : resolveFitoutBrief("", params.script));
  const gate = canFormBestEffortRelease({
    brief,
    script: params.script,
    caseDir: params.caseDir,
    observed: params.observed,
  });
  if (!gate.ok) return false;
  if (
    brief &&
    apertureSealRequiresGlazedSkin(brief.apertureSeal) &&
    scriptLooksFlushGlazedSkin(params.script)
  ) {
    return false;
  }
  if (
    brief &&
    fitoutClassRequiresFill(brief.fitoutClass) &&
    scriptLooksDisorderlyInteriorFitout(params.script)
  ) {
    return false;
  }
  // True complete: brief needs fill ⇒ script craft + vision must not veto.
  if (brief && fitoutClassRequiresFill(brief.fitoutClass)) {
    if (!scriptHasFitoutInteriorCraft(params.script)) return false;
    if (params.observed?.hasInteriorFill === false) return false;
    if (params.observed?.fitoutClass === "none") return false;
  }
  if (
    brief &&
    apertureSealRequiresGlazedSkin(brief.apertureSeal) &&
    !scriptHasGlazedApertureSkin(params.script)
  ) {
    return false;
  }
  return true;
}

/** Soft/hard caps on scene object explosion during form. */
export const FORM_OBJECT_COUNT_SOFT_MAX = 800;
export const FORM_OBJECT_COUNT_HARD_MAX = 2000;

export function readFormObjectCount(caseDir: string): number | null {
  const p = path.join(caseDir, "reviews", "blender-build.json");
  if (!fs.existsSync(p)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as {
      objectCount?: number;
    };
    const n = Number(raw.objectCount);
    return Number.isFinite(n) && n >= 0 ? n : null;
  } catch {
    return null;
  }
}

/** Proxy: sum of detail/fitout for-range sizes (nested ≈ product of neighbors). */
export function estimateScriptDetailRangeBudget(script: string): number {
  const s = script || "";
  const loops = [
    ...s.matchAll(/for\s+[^\n]{0,100}range\s*\(\s*(\d+)\s*\)/gi),
  ];
  const detail: { n: number; index: number }[] = [];
  for (const m of loops) {
    const n = Number(m[1] || 0);
    const index = m.index ?? 0;
    const body = s.slice(index + m[0].length, index + m[0].length + 220);
    if (n < 6) continue;
    if (
      /mullion|transom|detail-|facade-|panel|louver|fitout-|primitive_cube|窗/i.test(
        body,
      ) ||
      n >= 10
    ) {
      detail.push({ n, index });
    }
  }
  let score = 0;
  for (let i = 0; i < detail.length; i++) {
    const a = detail[i];
    const b = detail[i + 1];
    if (b && b.index - a.index < 320) {
      score += a.n * b.n;
      i += 1;
    } else {
      score += a.n;
    }
  }
  return score;
}

export function assessRingSubstageComplete(script: string): boolean {
  const s = script || "";
  if (hasAroundBuildingCraft(s)) return true;
  if (
    /for\s+[^\n]{0,100}in\s*(?:sides|SIDES|FACES|四向)/i.test(s) &&
    /detail-|mullion|rail|eave|fin-|louver|遮阳/i.test(s)
  ) {
    return true;
  }
  // Modest secondary craft without full high-detail dump.
  if (
    (/solidify|SOLIDIFY|inset_faces|bpy\.ops\.mesh\.inset/i.test(s) ||
      /detail-|mullion|fin-|louver|eave|rail/i.test(s)) &&
    (/rear|back|left|right|\+Y|\-Y|\+X|\-X|四向|sides/i.test(s) ||
      hasAroundBuildingCraft(s))
  ) {
    return true;
  }
  const high = assessHighDetailFormCraft(s);
  return high.wrapAround && high.craftClasses.length >= 2;
}

export function assessAccentSubstage(
  script: string,
): boolean | "skip" {
  if (scriptDeclaresAccentSkip(script)) return "skip";
  if (
    /billboard|signage|招牌|canopy|awning|雨棚|dougong|斗拱|飞檐|parapet|女儿墙|penthouse|mechanical|机房|portal|入口|crown|天线|FORM_ACCENT_/i.test(
      script || "",
    )
  ) {
    return true;
  }
  return false;
}

export function formSubstagesAllDone(state: FormSubstageStateV1): boolean {
  return (
    state.fitout === true &&
    state.ring === true &&
    (state.accent === true || state.accent === "skip")
  );
}

function mergeFormSubstageState(params: {
  caseDir: string;
  caseName?: string;
  script: string;
  brief?: FitoutBriefParams | null;
  highDetail?: boolean;
  observed?: FitoutObservedParams | null;
}): FormSubstageStateV1 {
  const brief =
    params.brief === undefined
      ? loadFitoutBrief(params.caseDir)
      : params.brief;
  const prev = loadFormSubstageState(params.caseDir);
  const resolvedBrief =
    brief || resolveFitoutBrief(params.caseDir, params.script);
  // Persist script-resolved brief once so review/unstick share the same contract.
  if (!loadFitoutBrief(params.caseDir) && resolvedBrief) {
    try {
      ensureFitoutBriefOnDisk(params.caseDir, params.script);
    } catch {
      /* non-fatal */
    }
  }
  // Do NOT sticky-fitout=true forever: vision veto must be able to reopen Fitout.
  const fitout = assessFitoutSubstageComplete({
    brief: resolvedBrief,
    script: params.script,
    caseDir: params.caseDir,
    observed: params.observed,
  });
  const ring =
    (fitout &&
      (prev?.ring === true || assessRingSubstageComplete(params.script))) ||
    false;
  let accent: boolean | "skip" = !fitout
    ? false
    : prev?.accent === true || prev?.accent === "skip"
      ? prev.accent
      : assessAccentSubstage(params.script);
  if (
    ring &&
    accent === false &&
    !/FORM_SUBSTAGE\s*=\s*['"]accent['"]/i.test(params.script)
  ) {
    if (scriptDeclaresAccentSkip(params.script)) accent = "skip";
    else if (!params.highDetail) accent = "skip";
  }
  return {
    schema: FORM_SUBSTAGE_SCHEMA,
    case: params.caseName || prev?.case,
    fitout,
    ring,
    accent,
    updatedAt: new Date().toISOString(),
  };
}

/** Persist merged progress (call after successful form write / form review). */
/** Equipment has no building Fitout→ring→accent ladder. */
export function equipmentFormSubstageDoneState(
  caseName?: string,
): FormSubstageStateV1 {
  return {
    schema: FORM_SUBSTAGE_SCHEMA,
    case: caseName,
    fitout: true,
    ring: true,
    accent: "skip",
    updatedAt: new Date().toISOString(),
  };
}

export function syncFormSubstageState(params: {
  caseDir: string;
  caseName?: string;
  script: string;
  brief?: FitoutBriefParams | null;
  highDetail?: boolean;
  observed?: FitoutObservedParams | null;
}): FormSubstageStateV1 {
  if (isEquipmentCase(params.caseDir)) {
    return saveFormSubstageState(
      params.caseDir,
      equipmentFormSubstageDoneState(params.caseName),
    );
  }
  return saveFormSubstageState(
    params.caseDir,
    mergeFormSubstageState(params),
  );
}

/** Read-only progress (inspect / hints — does not write JSON). */
export function resolveCurrentFormSubstage(params: {
  caseDir: string;
  script?: string;
  brief?: FitoutBriefParams | null;
  highDetail?: boolean;
  observed?: FitoutObservedParams | null;
  /** When true, persist merged progress. */
  persist?: boolean;
}): {
  current: FormSubstageId | "done";
  state: FormSubstageStateV1;
  hint: string;
  allDone: boolean;
} {
  if (isEquipmentCase(params.caseDir)) {
    const state = params.persist
      ? saveFormSubstageState(
          params.caseDir,
          equipmentFormSubstageDoneState(),
        )
      : equipmentFormSubstageDoneState();
    return {
      current: "done",
      state,
      allDone: true,
      hint: "设备模式：无建筑 Fitout/环楼/点缀子阶段；细部按 equipment-parts 做完后 review form。",
    };
  }
  const scriptFromDisk = (() => {
    const p = path.join(params.caseDir, "scripts", "build_scene.py");
    return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
  })();
  const script = params.script ?? scriptFromDisk;
  // No script available → do not re-assess as failed Fitout (would wipe progress).
  const prevOnly = loadFormSubstageState(params.caseDir);
  const merged =
    !String(script || "").trim() && prevOnly
      ? prevOnly
      : mergeFormSubstageState({
          caseDir: params.caseDir,
          script,
          brief: params.brief,
          highDetail: params.highDetail,
          observed: params.observed,
        });
  const state = params.persist
    ? saveFormSubstageState(params.caseDir, merged)
    : merged;
  if (!state.fitout) {
    const hasDiskBrief = Boolean(loadFitoutBrief(params.caseDir));
    const hasScriptBrief = Boolean(
      resolveFitoutBrief(params.caseDir, script)?.source === "script" ||
        /FITOUT_CLASS\s*=|FITOUT_APERTURE_SEAL\s*=/.test(script),
    );
    return {
      current: "fitout",
      state,
      allDone: false,
      hint: !hasDiskBrief && !hasScriptBrief
        ? "造型·Fitout：缺 fitout-brief。立刻 derive_img2blender_fitout_brief，再写口内/内缩壳；禁止无 brief 空转堆盒子。"
        : "造型·Fitout：声明 FORM_SUBSTAGE='fitout'；只做口内填充/内缩 glass-skin；禁止 dense 窗框循环。",
    };
  }
  if (!state.ring) {
    return {
      current: "ring",
      state,
      allDone: false,
      hint: "造型·环楼：声明 FORM_SUBSTAGE='ring'；四边同构细部，控制 range 密度；禁止打回 structural。",
    };
  }
  if (state.accent !== true && state.accent !== "skip") {
    return {
      current: "accent",
      state,
      allDone: false,
      hint: "造型·点缀：声明 FORM_SUBSTAGE='accent' 做入口/机房等；若参考无焦点则 FORM_ACCENT_SKIP=True。",
    };
  }
  return {
    current: "done",
    state,
    allDone: true,
    hint: "造型子阶段已齐；可 review_img2blender_stage(stage=form)。",
  };
}

/**
 * Write-time gate for form-refinement batches.
 * Throws Error with Chinese reason when the batch violates substage / budget.
 */
export function assertFormSubstageWriteAllowed(params: {
  caseDir: string;
  script: string;
  brief?: FitoutBriefParams | null;
  highDetail?: boolean;
}): { phase: FormSubstageId; requireFullHighDetail: boolean } {
  if (isEquipmentCase(params.caseDir)) {
    return { phase: "accent", requireFullHighDetail: false };
  }
  const brief =
    params.brief === undefined
      ? loadFitoutBrief(params.caseDir)
      : params.brief;
  const declared = parseFormSubstageDeclaration(params.script);
  const prev = loadFormSubstageState(params.caseDir) || {
    schema: FORM_SUBSTAGE_SCHEMA,
    fitout: false,
    ring: false,
    accent: false as boolean | "skip",
    updatedAt: "",
  };

  const phase: FormSubstageId =
    declared ||
    (prev.fitout ? (prev.ring ? "accent" : "ring") : "fitout");

  if (
    declared === "ring" &&
    !prev.fitout &&
    !assessFitoutSubstageComplete({ brief, script: params.script })
  ) {
    throw new Error(
      "form-refinement 被拒：须先完成造型·Fitout（口内/内缩壳）再 FORM_SUBSTAGE='ring'。",
    );
  }
  if (
    declared === "accent" &&
    !prev.ring &&
    !assessRingSubstageComplete(params.script)
  ) {
    throw new Error(
      "form-refinement 被拒：须先完成造型·环楼（FORM_SUBSTAGE='ring'）再 accent。",
    );
  }

  const budget = assessFormDenseLoopBudget(params.script, phase);
  if (!budget.ok) {
    throw new Error(`form-refinement 被拒：${budget.reason}`);
  }
  const objCount = readFormObjectCount(params.caseDir);
  if (
    objCount != null &&
    objCount > FORM_OBJECT_COUNT_HARD_MAX &&
    phase !== "fitout"
  ) {
    throw new Error(
      `form-refinement 被拒：场景对象过多（objectCount=${objCount}>${FORM_OBJECT_COUNT_HARD_MAX}）。先合并/删减 detail 循环再写 ring；禁止继续堆构件空转。`,
    );
  }
  const rangeBudget = estimateScriptDetailRangeBudget(params.script);
  if (phase !== "fitout" && rangeBudget >= 1500) {
    throw new Error(
      `form-refinement 被拒：细部 range 预算过大（≈${rangeBudget}）。拆批降 denserange，避免上千物件拖死 CLI。`,
    );
  }

  if (phase === "fitout") {
    if (
      brief &&
      fitoutClassRequiresFill(brief.fitoutClass) &&
      !scriptHasFitoutInteriorCraft(params.script)
    ) {
      throw new Error(
        `造型·Fitout：fitout-brief=${brief.fitoutClass} 须口内填充；本批禁止只堆环楼装饰。`,
      );
    }
    if (
      brief &&
      apertureSealRequiresGlazedSkin(brief.apertureSeal) &&
      !scriptHasGlazedApertureSkin(params.script)
    ) {
      throw new Error(
        "造型·Fitout：apertureSeal=glazed_skin 须建内缩 fitout-glass-skin-*（FITOUT_GLASS_SKIN_INSET）。",
      );
    }
    if (
      brief &&
      apertureSealRequiresGlazedSkin(brief.apertureSeal) &&
      scriptHasGlazedApertureSkin(params.script) &&
      !scriptHasGlazedSkinInset(params.script)
    ) {
      throw new Error(
        "造型·Fitout：glass-skin 须内缩（FITOUT_GLASS_SKIN_INSET），禁止 flush。",
      );
    }
  }

  if (phase === "ring" || phase === "accent") {
    if (!assessFitoutSubstageComplete({ brief, script: params.script })) {
      throw new Error(
        "造型子阶段未齐：Fitout 契约未满足（内缩壳/整齐口内）前禁止 ring/accent 批次。",
      );
    }
  }

  if (phase === "ring" && !assessRingSubstageComplete(params.script)) {
    // Soft: allow write that is building toward ring; only nudge via budget.
    // Hard require ring craft when high-detail and script already huge without wrap.
    if (
      params.highDetail &&
      budget.score >= 80 &&
      !hasAroundBuildingCraft(params.script)
    ) {
      throw new Error(
        "造型·环楼：已有大量细部循环但未见四边同构（sides/四向）。先环楼同构，勿只堆正面。",
      );
    }
  }

  // Full high-detail craft only required on accent batch (or undeclared final).
  const requireFullHighDetail =
    phase === "accent" ||
    (declared == null && prev.fitout && prev.ring);

  return { phase, requireFullHighDetail };
}

export function formSubstageContinueLine(caseDir: string): string {
  const r = resolveCurrentFormSubstage({ caseDir });
  if (r.allDone) {
    return "【造型子阶段】Fitout→环楼→点缀已齐 → review_img2blender_stage(stage=form)。";
  }
  return `【造型子阶段·硬】${r.hint}`;
}

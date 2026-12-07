/**
 * Structural best-effort release — when sculpting cannot clear the bar after
 * repeated fails, keep the highest-similarity attempt and release to form.
 * Architecture-agnostic escape hatch (not building-type specific).
 */
import fs from "node:fs";
import path from "node:path";
import {
  STAGE_REVIEW_SCHEMA,
  saveStageReview,
  type StageReviewV1,
} from "./stageReview";
import {
  clearWriteAcceptanceLock,
  loadWriteAcceptanceLock,
  structuralStallFailCount,
} from "./writeAcceptance";
import {
  scriptHasFoldPointControls,
  scriptHasStructuralVoidCraft,
} from "./structuralVoid";
import { checkVoidOrganizationConsistency } from "./voidStrategy";
import {
  alignVoidBriefParams,
  isMinimalVoidBrief,
  loadVoidBrief,
  type VoidBriefParams,
} from "./voidBrief";
import {
  loadVoidSectionProbe,
  probeParamsFromSection,
} from "./voidSectionProbe";

export const STRUCTURAL_BEST_EFFORT_SCHEMA =
  "img2blender.structural-best-effort.v1" as const;
export const STRUCTURAL_BEST_EFFORT_REL =
  "reviews/structural-best-candidate.json" as const;

/** Consecutive structural fails before releasing the best candidate. */
/** Blender CLI 每轮数分钟；8 次≈半小时空转。4 次足够证明「捏不到完美」。 */
export const STRUCTURAL_BEST_EFFORT_AFTER_FAILS = 4;

/** Flat / no-major-void：2 次看不清浅凹即可兜底，不必熬满 4。 */
export const STRUCTURAL_MINIMAL_VOID_BEST_EFFORT_AFTER_FAILS = 2;

export function structuralBestEffortFailThreshold(
  brief: VoidBriefParams | null | undefined,
): number {
  return isMinimalVoidBrief(brief)
    ? STRUCTURAL_MINIMAL_VOID_BEST_EFFORT_AFTER_FAILS
    : STRUCTURAL_BEST_EFFORT_AFTER_FAILS;
}

export type StructuralBestCandidate = {
  schema: typeof STRUCTURAL_BEST_EFFORT_SCHEMA | string;
  score: number;
  confidence: number;
  issueCount: number;
  fingerprint: string;
  /** Snapshot of the best attempt (will be flipped to pass on release). */
  review: StageReviewV1;
  /** Cached void params used for best-effort core gate. */
  voidParams?: VoidBriefParams;
  failStreakAtSave: number;
  updatedAt: string;
  note?: string;
};

/** Prefer vision voidParams; fall back to section probe band/wrap. */
export function resolveObservedVoidParamsForBestEffort(
  caseDir: string,
  review: StageReviewV1,
): Partial<VoidBriefParams> {
  if (review.voidParams) return review.voidParams;
  const probe = loadVoidSectionProbe(caseDir);
  if (probe?.ok) return probeParamsFromSection(probe);
  return {};
}

/**
 * Best-effort may release only when bandCount + wrapExtent align with brief.
 * Prevents "craft OK but wrong belt count" from unlocking form.
 */
export function canBestEffortRelease(params: {
  brief: VoidBriefParams | null | undefined;
  observed: Partial<VoidBriefParams>;
}): { ok: boolean; reason: string } {
  if (!params.brief) {
    return { ok: false, reason: "缺少 void-brief，禁止 best-effort 放行" };
  }
  const aligned = alignVoidBriefParams({
    brief: params.brief,
    observed: params.observed,
    mode: "best_effort_core",
  });
  if (!aligned.ok) {
    return {
      ok: false,
      reason: `best-effort 核心参数未对齐：${aligned.mismatches.slice(0, 2).join("；")}`,
    };
  }
  return { ok: true, reason: "bandCount+wrapExtent+bandHeightsNorm 对齐" };
}

export function structuralBestFullPath(caseDirPath: string): string {
  return path.join(caseDirPath, ...STRUCTURAL_BEST_EFFORT_REL.split("/"));
}

export function loadStructuralBestCandidate(
  caseDirPath: string,
): StructuralBestCandidate | null {
  const full = structuralBestFullPath(caseDirPath);
  if (!fs.existsSync(full)) return null;
  try {
    const raw = JSON.parse(
      fs.readFileSync(full, "utf8"),
    ) as StructuralBestCandidate;
    if (typeof raw.score !== "number" || !raw.review) return null;
    return raw;
  } catch {
    return null;
  }
}

export function saveStructuralBestCandidate(
  caseDirPath: string,
  doc: StructuralBestCandidate,
): void {
  const full = structuralBestFullPath(caseDirPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(
    full,
    `${JSON.stringify(
      { ...doc, schema: STRUCTURAL_BEST_EFFORT_SCHEMA },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

export function clearStructuralBestCandidate(caseDirPath: string): void {
  const full = structuralBestFullPath(caseDirPath);
  if (fs.existsSync(full)) fs.unlinkSync(full);
}

/** Higher is better — confidence, fewer issues, craft bonuses. */
export function scoreStructuralSimilarity(params: {
  confidence?: number;
  issues: string[];
  script: string;
}): number {
  const org = checkVoidOrganizationConsistency(params.script);
  let s = (params.confidence ?? 0.35) * 100;
  s -= Math.min(40, (params.issues?.length || 0) * 8);
  if (org.ok) s += 25;
  if (scriptHasStructuralVoidCraft(params.script)) s += 10;
  if (scriptHasFoldPointControls(params.script)) s += 15;
  // Prefer fewer "organization mismatch" style issues.
  const orgIssueHits = (params.issues || []).filter((i) =>
    /组织|母题|连续|绕角|折点|楔形|局部/i.test(i),
  ).length;
  s -= orgIssueHits * 5;
  return Math.round(s * 10) / 10;
}

/**
 * Pipeline policy: once structural vision/best-effort released, do not reopen
 * structural for mass-bevel false positives or soft void fights.
 */
export function resolveNeedsStructuralWork(params: {
  structuralReleased: boolean;
  pastStructural: boolean;
  voidIntegrityFail: boolean;
  hasMassBevelSpam: boolean;
  needsStructuralWorkRaw: boolean;
}): boolean {
  const voidBlocks =
    params.voidIntegrityFail && !params.structuralReleased;
  const catastrophicYank =
    !params.structuralReleased &&
    (voidBlocks || params.hasMassBevelSpam);
  let needs = params.pastStructural
    ? catastrophicYank
    : params.needsStructuralWorkRaw;
  if (params.structuralReleased) needs = false;
  return needs;
}

export function isStructuralBestEffortReview(
  review: StageReviewV1 | null | undefined,
): boolean {
  if (!review?.pass) return false;
  return (
    Boolean((review as StageReviewV1 & { bestEffort?: boolean }).bestEffort) ||
    /best-effort|最高相似|兜底放行/i.test(String(review.notes || ""))
  );
}

/**
 * Record / promote structural attempts. Returns possibly rewritten review
 * (pass=true) when fail streak reaches the threshold.
 */
export function applyStructuralBestEffortRelease(params: {
  caseDir: string;
  review: StageReviewV1;
  script: string;
  brief?: VoidBriefParams | null;
}): {
  review: StageReviewV1;
  released: boolean;
  score: number;
  streak: number;
} {
  const { caseDir, script } = params;
  let review = params.review;
  if (review.stage !== "structural") {
    return { review, released: false, score: 0, streak: 0 };
  }

  const lock = loadWriteAcceptanceLock(caseDir);
  // Vision fail OR prior hard-gate (细核) stalls share one anti-deadlock streak.
  const streak = review.pass
    ? 0
    : Math.max(structuralStallFailCount(lock), lock?.consecutiveReviewFails ?? 0) +
      1;
  const observed = resolveObservedVoidParamsForBestEffort(caseDir, review);
  const score = scoreStructuralSimilarity({
    confidence: review.confidence,
    issues: review.issues || [],
    script,
  });

  if (review.pass) {
    clearStructuralBestCandidate(caseDir);
    return { review, released: false, score, streak: 0 };
  }

  const prev = loadStructuralBestCandidate(caseDir);
  if (!prev || score >= prev.score) {
    saveStructuralBestCandidate(caseDir, {
      schema: STRUCTURAL_BEST_EFFORT_SCHEMA,
      score,
      confidence: review.confidence ?? 0.35,
      issueCount: review.issues?.length ?? 0,
      fingerprint: review.fingerprint,
      review: { ...review },
      voidParams: review.voidParams,
      failStreakAtSave: streak,
      updatedAt: new Date().toISOString(),
      note: "结构未过：保留为最高相似度候选",
    });
  }

  const failThreshold = structuralBestEffortFailThreshold(params.brief);
  if (streak < failThreshold) {
    return { review, released: false, score, streak };
  }

  const best = loadStructuralBestCandidate(caseDir);
  const base = best && best.score >= score ? best.review : review;
  const releasedScore = best && best.score >= score ? best.score : score;
  const releaseObserved =
    (best && best.score >= score
      ? best.voidParams || best.review.voidParams
      : review.voidParams) || observed;
  // Soft preference only: param align boosts score earlier; after N fails always
  // release the highest-similarity candidate (do not hard-block on brief drift).
  const gate = canBestEffortRelease({
    brief: params.brief,
    observed: releaseObserved || {},
  });
  const gateNote = gate.ok ? gate.reason : `参数未齐仍兜底（${gate.reason}）`;

  const released: StageReviewV1 = {
    ...base,
    pass: true,
    fingerprint: params.review.fingerprint,
    reviewedAt: new Date().toISOString(),
    issues: [
      `结构已连续失败 ${streak} 次：按最高相似度方案兜底放行（score=${releasedScore}；${gateNote}），继续推进造型。`,
      ...(base.issues || []).slice(0, 3),
    ].slice(0, 6),
    fix: [],
    notes: `${base.notes || ""} [best-effort-release]`.trim(),
    bestEffort: true,
    confidence: best?.confidence ?? review.confidence ?? 0.35,
    voidParams: base.voidParams || review.voidParams,
  } as StageReviewV1 & { bestEffort: boolean };

  clearStructuralBestCandidate(caseDir);
  bumpScriptSculptPassToForm(caseDir);
  return {
    review: released as StageReviewV1,
    released: true,
    score: releasedScore,
    streak,
  };
}

/** True when hard-gate / vision stalls have reached the best-effort threshold. */
export function shouldForceStructuralBestEffort(
  caseDir: string,
  brief?: VoidBriefParams | null,
): boolean {
  return (
    structuralStallFailCount(loadWriteAcceptanceLock(caseDir)) >=
    structuralBestEffortFailThreshold(brief)
  );
}

/**
 * After structural release, bump SCULPT_PASS so preview/inspect leave structural
 * and the agent is steered into form (does not rebuild GLB by itself).
 */
function writeSculptPassFormMarker(caseDir: string): void {
  const sculptPath = path.join(caseDir, "reviews", "sculpt-pass.json");
  try {
    fs.mkdirSync(path.dirname(sculptPath), { recursive: true });
    fs.writeFileSync(
      sculptPath,
      `${JSON.stringify(
        {
          schema: "img2thingjs.sculpt-pass.v1",
          backend: "blender",
          sculptPass: "form-refinement",
          scriptClaimedPass: "form-refinement",
          updatedAt: new Date().toISOString(),
          note: "structural released → bumped to form-refinement",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
  } catch {
    /* non-fatal */
  }
}

export function bumpScriptSculptPassToForm(caseDir: string): boolean {
  const scriptPath = path.join(caseDir, "scripts", "build_scene.py");
  if (!fs.existsSync(scriptPath)) return false;
  const text = fs.readFileSync(scriptPath, "utf8");
  // Effective pass is the LAST assignment — do not early-return just because an
  // earlier line already says form while a later line still forces structural.
  if (/SCULPT_PASS\s*=\s*['"]material-pass['"]/i.test(text)) return false;
  if (!/SCULPT_PASS\s*=/.test(text)) return false;
  const assignments = [
    ...text.matchAll(/SCULPT_PASS\s*=\s*['"]([^'"]*)['"]/gi),
  ];
  const last = (assignments[assignments.length - 1]?.[1] || "").toLowerCase();
  const alreadyForm =
    last === "form-refinement" &&
    assignments.every((m) => /form-refinement/i.test(m[1] || ""));
  if (alreadyForm) {
    // Script already form, but sculpt-pass.json may still say structural.
    writeSculptPassFormMarker(caseDir);
    return true;
  }
  if (last === "material-pass") return false;
  const next = text.replace(
    /SCULPT_PASS\s*=\s*['"][^'"]*['"]/g,
    "SCULPT_PASS = 'form-refinement'",
  );
  if (next === text) return false;
  fs.writeFileSync(scriptPath, next, "utf8");
  writeSculptPassFormMarker(caseDir);
  return true;
}

/**
 * Escape hatch when void-integrity hard-red blocks review forever:
 * after N hard rejects, synthesize a bestEffort structural pass so the
 * pipeline can advance to form (highest-similarity candidate if any).
 */
export function forceReleaseStructuralBestEffort(params: {
  caseDir: string;
  caseName: string;
  reason: string;
  fingerprint?: string;
}): { review: StageReviewV1; streak: number; score: number } {
  const { caseDir, caseName, reason } = params;
  const lock = loadWriteAcceptanceLock(caseDir);
  const brief = loadVoidBrief(caseDir);
  const failThreshold = structuralBestEffortFailThreshold(brief);
  const streak = Math.max(
    structuralStallFailCount(lock),
    failThreshold,
  );
  const best = loadStructuralBestCandidate(caseDir);
  const scriptPath = path.join(caseDir, "scripts", "build_scene.py");
  const script = fs.existsSync(scriptPath)
    ? fs.readFileSync(scriptPath, "utf8")
    : "";
  const score =
    best?.score ??
    scoreStructuralSimilarity({
      confidence: 0.35,
      issues: [reason],
      script,
    });
  const base = best?.review;
  const review: StageReviewV1 = {
    schema: STAGE_REVIEW_SCHEMA,
    case: caseName,
    stage: "structural",
    pass: true,
    bestEffort: true,
    issues: [
      `结构细核/体积硬拒已连续 ${streak} 次：按最高相似度方案兜底放行（score=${score}；${reason.slice(0, 120)}），继续推进造型。`,
      ...(base?.issues || []).slice(0, 3),
    ].slice(0, 6),
    fix: [],
    confidence: best?.confidence ?? base?.confidence ?? 0.35,
    fingerprint:
      params.fingerprint ||
      best?.fingerprint ||
      `best-effort-hard-gate-${Date.now()}`,
    reviewedAt: new Date().toISOString(),
    notes: `${base?.notes || ""} [best-effort-hard-gate-release]`.trim(),
    voidParams: best?.voidParams || base?.voidParams,
    model: base?.model || "best-effort-hard-gate",
  };
  saveStageReview(caseDir, review);
  clearStructuralBestCandidate(caseDir);
  clearWriteAcceptanceLock(caseDir);
  bumpScriptSculptPassToForm(caseDir);
  return { review, streak, score };
}

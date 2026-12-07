/**
 * Form-stage best-effort release — same escape hatch as structural:
 * after repeated fails, keep highest-similarity attempt and release to material.
 */
import fs from "node:fs";
import path from "node:path";
import type { StageReviewV1 } from "./stageReview";
import { loadWriteAcceptanceLock } from "./writeAcceptance";
import {
  canFormBestEffortRelease,
  fitoutClassRequiresFill,
  type FitoutBriefParams,
  type FitoutObservedParams,
} from "./fitoutBrief";
import { resolveCurrentFormSubstage } from "./formSubstage";
import {
  isEquipmentCase,
  readEquipmentFamilyFromDir,
  readEquipmentPartsFromDir,
} from "./equipmentMode";
import { assessEquipmentScriptGate } from "./equipmentFamilies";

export const FORM_BEST_EFFORT_SCHEMA =
  "img2blender.form-best-effort.v1" as const;
export const FORM_BEST_EFFORT_REL =
  "reviews/form-best-candidate.json" as const;

/** Consecutive form fails before releasing the best candidate (aligned with structural). */
export const FORM_BEST_EFFORT_AFTER_FAILS = 4;

/** No fill-contract (fitoutClass=none 等)：环楼细节看不清时 2 次即可兜底，不必熬满 4。 */
export const FORM_NO_FILL_BEST_EFFORT_AFTER_FAILS = 2;

export function formBestEffortFailThreshold(
  brief: FitoutBriefParams | null | undefined,
  opts?: { equipment?: boolean },
): number {
  if (opts?.equipment) {
    return FORM_NO_FILL_BEST_EFFORT_AFTER_FAILS;
  }
  if (brief && !fitoutClassRequiresFill(brief.fitoutClass)) {
    return FORM_NO_FILL_BEST_EFFORT_AFTER_FAILS;
  }
  return FORM_BEST_EFFORT_AFTER_FAILS;
}

export type FormBestCandidate = {
  schema: typeof FORM_BEST_EFFORT_SCHEMA | string;
  score: number;
  confidence: number;
  issueCount: number;
  fingerprint: string;
  review: StageReviewV1;
  failStreakAtSave: number;
  updatedAt: string;
  note?: string;
};

export function formBestFullPath(caseDirPath: string): string {
  return path.join(caseDirPath, ...FORM_BEST_EFFORT_REL.split("/"));
}

export function loadFormBestCandidate(
  caseDirPath: string,
): FormBestCandidate | null {
  const full = formBestFullPath(caseDirPath);
  if (!fs.existsSync(full)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as FormBestCandidate;
    if (typeof raw.score !== "number" || !raw.review) return null;
    return raw;
  } catch {
    return null;
  }
}

export function saveFormBestCandidate(
  caseDirPath: string,
  doc: FormBestCandidate,
): void {
  const full = formBestFullPath(caseDirPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(
    full,
    `${JSON.stringify({ ...doc, schema: FORM_BEST_EFFORT_SCHEMA }, null, 2)}\n`,
    "utf8",
  );
}

export function clearFormBestCandidate(caseDirPath: string): void {
  const full = formBestFullPath(caseDirPath);
  if (fs.existsSync(full)) fs.unlinkSync(full);
}

/** Higher is better — confidence, fewer issues, form-craft bonuses. */
export function scoreFormSimilarity(params: {
  confidence?: number;
  issues: string[];
  script: string;
}): number {
  const script = params.script || "";
  let s = (params.confidence ?? 0.35) * 100;
  s -= Math.min(40, (params.issues?.length || 0) * 8);
  if (/SOLIDIFY|solidify|inset|extrude/i.test(script)) s += 12;
  if (/detail-|facade-|balcony|railing|mullion|cornice|canopy/i.test(script)) {
    s += 10;
  }
  if (/fitout-|glass-|deck-|soffit-|reveal-wall|FITOUT_CLASS/i.test(script)) {
    s += 18;
  }
  if (/rooftop|signage|vivo|curtain|lobby/i.test(script)) s += 6;
  const motifHits = (params.issues || []).filter((i) =>
    /正面|背面|空盒|悬空|贴纸|缺细部|不像|Fitout|口内|玻璃/i.test(i),
  ).length;
  s -= motifHits * 5;
  return Math.round(s * 10) / 10;
}

export function isFormBestEffortReview(
  review: StageReviewV1 | null | undefined,
): boolean {
  if (!review?.pass || review.stage !== "form") return false;
  return (
    Boolean((review as StageReviewV1 & { bestEffort?: boolean }).bestEffort) ||
    /best-effort|最高相似|兜底放行/i.test(String(review.notes || ""))
  );
}

/**
 * Record / promote form attempts. Flips to pass after fail streak threshold.
 */
export function applyFormBestEffortRelease(params: {
  caseDir: string;
  review: StageReviewV1;
  script: string;
  brief?: FitoutBriefParams | null;
  observed?: FitoutObservedParams | null;
}): {
  review: StageReviewV1;
  released: boolean;
  score: number;
  streak: number;
} {
  const { caseDir, script } = params;
  let review = params.review;
  if (review.stage !== "form") {
    return { review, released: false, score: 0, streak: 0 };
  }

  const lock = loadWriteAcceptanceLock(caseDir);
  const streak = review.pass ? 0 : (lock?.consecutiveReviewFails ?? 0) + 1;
  const score = scoreFormSimilarity({
    confidence: review.confidence,
    issues: review.issues || [],
    script,
  });

  if (review.pass) {
    clearFormBestCandidate(caseDir);
    return { review, released: false, score, streak: 0 };
  }

  const prev = loadFormBestCandidate(caseDir);
  if (!prev || score >= prev.score) {
    saveFormBestCandidate(caseDir, {
      schema: FORM_BEST_EFFORT_SCHEMA,
      score,
      confidence: review.confidence ?? 0.35,
      issueCount: review.issues?.length ?? 0,
      fingerprint: review.fingerprint,
      review: { ...review },
      failStreakAtSave: streak,
      updatedAt: new Date().toISOString(),
      note: "造型未过：保留为最高相似度候选",
    });
  }

  const failThreshold = formBestEffortFailThreshold(params.brief, {
    equipment: isEquipmentCase(caseDir),
  });
  if (streak < failThreshold) {
    return { review, released: false, score, streak };
  }

  // Hard floor: building needs Fitout craft; equipment needs parts gate (no Fitout).
  let releaseReason = "";
  if (isEquipmentCase(caseDir)) {
    const eqGate = assessEquipmentScriptGate({
      script,
      familyId: readEquipmentFamilyFromDir(caseDir),
      stage: "form-refinement",
      caseParts: readEquipmentPartsFromDir(caseDir),
    });
    if (!eqGate.ok) {
      return {
        review: {
          ...review,
          issues: [
            `细部已连续失败 ${streak} 次，但设备零件门禁未过：${eqGate.reasons.slice(0, 2).join("；")}——禁止兜底进材质。`,
            ...review.issues,
          ].slice(0, 8),
          fix: [
            "按 reviews/equipment-parts.json 补缺 detail-*/cue-* 后再验收。",
            ...review.fix,
          ].slice(0, 8),
          notes: `${review.notes || ""} [best-effort-blocked-equipment]`.trim(),
        },
        released: false,
        score,
        streak,
      };
    }
    releaseReason = "设备零件门禁已过";
  } else {
    const gate = canFormBestEffortRelease({
      brief: params.brief,
      script,
      observed: params.observed || review.fitoutParams,
      caseDir,
    });
    if (!gate.ok) {
      return {
        review: {
          ...review,
          issues: [
            `造型已连续失败 ${streak} 次，但${gate.reason}——禁止兜底进材质。`,
            ...review.issues,
          ].slice(0, 8),
          fix: [
            "对照 fitout-brief 补口内 Fitout（玻璃/后退墙+楼板/deck），声明 FITOUT_CLASS 后再验收。",
            ...review.fix,
          ].slice(0, 8),
          notes: `${review.notes || ""} [best-effort-blocked-fitout]`.trim(),
        },
        released: false,
        score,
        streak,
      };
    }
    releaseReason = gate.reason;
  }

  const sub = resolveCurrentFormSubstage({
    caseDir,
    script,
  });
  const subNote = sub.allDone
    ? ""
    : `；子阶段未齐仍放行（${sub.hint}）`;

  const best = loadFormBestCandidate(caseDir);
  const base = best && best.score >= score ? best.review : review;
  const releasedScore = best && best.score >= score ? best.score : score;
  const released: StageReviewV1 = {
    ...base,
    pass: true,
    fingerprint: params.review.fingerprint,
    reviewedAt: new Date().toISOString(),
    issues: [
      `造型已连续失败 ${streak} 次：按最高相似度方案兜底放行（score=${releasedScore}；${releaseReason}${subNote}），继续推进材质。`,
      ...(base.issues || []).slice(0, 3),
    ].slice(0, 6),
    fix: [],
    notes: `${base.notes || ""} [best-effort-release]${
      sub.allDone ? "" : " [best-effort-soft-substage]"
    }`.trim(),
    bestEffort: true,
    confidence: best?.confidence ?? review.confidence ?? 0.35,
    fitoutParams: base.fitoutParams || review.fitoutParams,
  } as StageReviewV1 & { bestEffort: boolean };

  clearFormBestCandidate(caseDir);
  return {
    review: released as StageReviewV1,
    released: true,
    score: releasedScore,
    streak,
  };
}

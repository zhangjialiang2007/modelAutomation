/**
 * Post-write acceptance lock — every build_scene change must be reviewed
 * before another write stacks on top. Failed reviews allow one patch only.
 * After repeated fails on the same fingerprint, empty re-review is forbidden
 * until the script is rewritten (generic for all stages).
 */
import fs from "node:fs";
import path from "node:path";
import type { StageReviewId } from "./stageReview";
import { loadVoidStrategy } from "./voidStrategy";

export const WRITE_ACCEPTANCE_SCHEMA =
  "img2blender.write-acceptance.v1" as const;

export const WRITE_ACCEPTANCE_REL =
  "reviews/write-acceptance-lock.json" as const;

/** Consecutive vision fails on the same fingerprint before blocking empty review. */
export const EMPTY_REVIEW_FAIL_THRESHOLD = 2;

export type WriteAcceptanceLock = {
  schema: typeof WRITE_ACCEPTANCE_SCHEMA | string;
  /** True after a write while stage review is pending — next action must be review. */
  mustReviewBeforeNextWrite: boolean;
  /**
   * True after ≥EMPTY_REVIEW_FAIL_THRESHOLD fails on the same fingerprint —
   * next action must be write/patch; empty review_img2blender_stage is rejected.
   */
  mustWriteBeforeNextReview: boolean;
  stage: StageReviewId | null;
  consecutiveReviewFails: number;
  /**
   * Consecutive void-integrity / thin-core hard rejects (write path).
   * Counts toward the same anti-stall threshold as vision fails so best-effort
   * can still fire when review is forbidden.
   */
  consecutiveHardGateFails?: number;
  /** Fingerprint of the last failed review (script/mesh state). */
  lastFailFingerprint?: string;
  updatedAt: string;
  note?: string;
};

/** Combined stall counter: vision fails + hard-gate (细核) rejects. */
export function structuralStallFailCount(
  lock: WriteAcceptanceLock | null | undefined,
): number {
  if (!lock) return 0;
  return Math.max(
    Number(lock.consecutiveReviewFails || 0),
    Number(lock.consecutiveHardGateFails || 0),
  );
}

export function writeAcceptanceFullPath(caseDirPath: string): string {
  return path.join(caseDirPath, ...WRITE_ACCEPTANCE_REL.split("/"));
}

export function loadWriteAcceptanceLock(
  caseDirPath: string,
): WriteAcceptanceLock | null {
  const full = writeAcceptanceFullPath(caseDirPath);
  if (!fs.existsSync(full)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as WriteAcceptanceLock;
    if (typeof raw.mustReviewBeforeNextWrite !== "boolean") return null;
    return {
      ...raw,
      mustWriteBeforeNextReview: Boolean(raw.mustWriteBeforeNextReview),
      consecutiveReviewFails: Number(raw.consecutiveReviewFails || 0),
      consecutiveHardGateFails: Number(
        (raw as WriteAcceptanceLock).consecutiveHardGateFails || 0,
      ),
      lastFailFingerprint:
        typeof raw.lastFailFingerprint === "string"
          ? raw.lastFailFingerprint
          : undefined,
    };
  } catch {
    return null;
  }
}

export function saveWriteAcceptanceLock(
  caseDirPath: string,
  lock: WriteAcceptanceLock,
): void {
  const full = writeAcceptanceFullPath(caseDirPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(
    full,
    JSON.stringify(
      {
        ...lock,
        schema: WRITE_ACCEPTANCE_SCHEMA,
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    "utf8",
  );
}

export function clearWriteAcceptanceLock(caseDirPath: string): void {
  const full = writeAcceptanceFullPath(caseDirPath);
  if (fs.existsSync(full)) fs.unlinkSync(full);
}

/** After a successful stage review (pass or fail), unlock the post-write hold. */
export function markStageReviewCompleted(params: {
  caseDir: string;
  stage: StageReviewId;
  pass: boolean;
  previousFails?: number;
  /** Current stage fingerprint — used to block empty re-review. */
  fingerprint?: string;
}): WriteAcceptanceLock {
  const prev = loadWriteAcceptanceLock(params.caseDir);
  const fails = params.pass
    ? 0
    : (params.previousFails ?? prev?.consecutiveReviewFails ?? 0) + 1;
  const fp = params.fingerprint || prev?.lastFailFingerprint || "";
  const sameFp =
    Boolean(fp) &&
    Boolean(prev?.lastFailFingerprint) &&
    prev!.lastFailFingerprint === fp;
  const mustWrite =
    !params.pass &&
    (fails >= EMPTY_REVIEW_FAIL_THRESHOLD ||
      (sameFp && (prev?.consecutiveReviewFails ?? 0) >= 1));

  const lock: WriteAcceptanceLock = {
    schema: WRITE_ACCEPTANCE_SCHEMA,
    mustReviewBeforeNextWrite: false,
    mustWriteBeforeNextReview: mustWrite,
    stage: params.stage,
    consecutiveReviewFails: fails,
    consecutiveHardGateFails: params.pass
      ? 0
      : prev?.consecutiveHardGateFails ?? 0,
    lastFailFingerprint: params.pass ? undefined : fp || prev?.lastFailFingerprint,
    updatedAt: new Date().toISOString(),
    note: params.pass
      ? "验收通过，写锁清除"
      : mustWrite
        ? `验收未过已连续 ${fails} 次（同稿）：禁止再空 review；立刻 write/patch scripts/build_scene.py 按 issues 改几何，改完再复验`
        : "验收未过：只许一次 old_string/new_string 按 issues 纠正，改完必须复验；禁止整文件叠改",
  };
  if (params.pass) {
    clearWriteAcceptanceLock(params.caseDir);
    return lock;
  }
  saveWriteAcceptanceLock(params.caseDir, lock);
  return lock;
}

/** After build_scene write while a stage review is pending (hard gate green). */
export function markWriteAwaitingReview(params: {
  caseDir: string;
  stage: StageReviewId | null;
}): WriteAcceptanceLock {
  const prev = loadWriteAcceptanceLock(params.caseDir);
  const lock: WriteAcceptanceLock = {
    schema: WRITE_ACCEPTANCE_SCHEMA,
    mustReviewBeforeNextWrite: true,
    mustWriteBeforeNextReview: false,
    stage: params.stage,
    consecutiveReviewFails: prev?.consecutiveReviewFails ?? 0,
    consecutiveHardGateFails: prev?.consecutiveHardGateFails ?? 0,
    lastFailFingerprint: prev?.lastFailFingerprint,
    updatedAt: new Date().toISOString(),
    note: "写后须先验收，禁止在未验收/错稿上继续叠写",
  };
  saveWriteAcceptanceLock(params.caseDir, lock);
  return lock;
}

/**
 * Hard gate not green (e.g. void integrity / thin core) — forbid parking on review.
 * Clears mustReviewBeforeNextWrite so the agent is pushed to rewrite geometry.
 * Also increments hard-gate + review fail streaks so ≥N stalls can still
 * trigger structural best-effort (review was unreachable while hard-red).
 */
export function markHardGateRejectsReview(params: {
  caseDir: string;
  stage: StageReviewId | null;
  reason: string;
}): WriteAcceptanceLock {
  const prev = loadWriteAcceptanceLock(params.caseDir);
  const hardFails = (prev?.consecutiveHardGateFails ?? 0) + 1;
  // Keep vision streak in lockstep so best-effort / prompts see one counter.
  const reviewFails = Math.max(
    prev?.consecutiveReviewFails ?? 0,
    hardFails,
  );
  const lock: WriteAcceptanceLock = {
    schema: WRITE_ACCEPTANCE_SCHEMA,
    mustReviewBeforeNextWrite: false,
    mustWriteBeforeNextReview: true,
    stage: params.stage ?? prev?.stage ?? null,
    consecutiveReviewFails: reviewFails,
    consecutiveHardGateFails: hardFails,
    lastFailFingerprint: prev?.lastFailFingerprint,
    updatedAt: new Date().toISOString(),
    note: `硬门禁未过禁止验收：${params.reason.slice(0, 160)}。立刻 write 修几何（细核硬拒 ${hardFails} 次）。达阈值将自动 best-effort 放行结构。`,
  };
  saveWriteAcceptanceLock(params.caseDir, lock);
  return lock;
}

/**
 * Gate review_img2blender_stage — block empty re-review on unchanged fingerprint.
 */
export function assertReviewAllowedAfterFails(params: {
  caseDir: string;
  stage: StageReviewId;
  fingerprint: string;
}): void {
  const lock = loadWriteAcceptanceLock(params.caseDir);
  if (!lock) return;

  const fp = params.fingerprint || "";
  const sameFp =
    Boolean(fp) &&
    Boolean(lock.lastFailFingerprint) &&
    lock.lastFailFingerprint === fp;

  if (lock.mustWriteBeforeNextReview && sameFp) {
    throw new Error(
      `【禁空验收】${params.stage} 已连续失败 ${lock.consecutiveReviewFails} 次且脚本指纹未变。` +
        `禁止再调用 review_img2blender_stage。立刻 write/patch scripts/build_scene.py 按 issues/fix 改几何（结构细核→减凹深或改 displace；造型→按 FORM_SUBSTAGE 分批），改完再复验。`,
    );
  }

  if (
    sameFp &&
    lock.consecutiveReviewFails >= EMPTY_REVIEW_FAIL_THRESHOLD
  ) {
    throw new Error(
      `【禁空验收】${params.stage} 同稿已失败 ${lock.consecutiveReviewFails} 次。` +
        `禁止空转 review；先 rewrite 几何再验收。`,
    );
  }
}

/**
 * Gate a build_scene write against the acceptance lock.
 * Throws Error with a Chinese message when the write must be stopped.
 */
export function assertWriteAllowedAfterAcceptance(params: {
  caseDir: string;
  needsStageReview: boolean;
  stageReviewFailed: boolean;
  stageReviewPending: StageReviewId | null;
  patchMode: boolean;
  /** Local-patch / auto-pipeline off: still block unreviewed stacking when review is pending. */
  localPatch?: boolean;
}): void {
  const {
    needsStageReview,
    stageReviewFailed,
    stageReviewPending,
    patchMode,
  } = params;
  if (!needsStageReview && !loadWriteAcceptanceLock(params.caseDir)?.mustWriteBeforeNextReview) {
    return;
  }

  const stage = stageReviewPending || "blockout";
  const lock = loadWriteAcceptanceLock(params.caseDir);

  // Failed reviews that require a write: always allow patch (and structural rebuild).
  if (lock?.mustWriteBeforeNextReview) {
    const voidRebuild =
      stage === "structural" &&
      loadVoidStrategy(params.caseDir)?.requireRebuild === true;
    if (!patchMode && stage === "structural" && (voidRebuild || (lock.consecutiveReviewFails ?? 0) >= 2)) {
      return;
    }
    if (!patchMode && stage !== "structural") {
      throw new Error(
        `【写后验收锁】验收未过 ${stage}：禁止整文件重写。` +
          `只用 old_string+new_string 小步纠正；当前须先改几何，禁止空 review。`,
      );
    }
    return;
  }

  if (!needsStageReview) return;

  // Hard green + no failed review on current fingerprint → must review before any more edits.
  if (!stageReviewFailed) {
    throw new Error(
      `【写后验收锁】硬门禁已过 / 文件已变更，尚未 review_img2blender_stage(stage=${stage})。` +
        `禁止再改 scripts/build_scene.py。立刻验收；未验收不得叠写。`,
    );
  }

  // Failed review: one corrective patch only, then must re-review.
  if (lock?.mustReviewBeforeNextWrite) {
    throw new Error(
      `【写后验收锁】上一刀纠正尚未复验（stage=${stage}）。` +
        `禁止在错稿上继续叠改。立刻 review_img2blender_stage(stage=${stage})。`,
    );
  }

  const fails = lock?.consecutiveReviewFails ?? 0;
  const voidRebuild =
    stage === "structural" &&
    loadVoidStrategy(params.caseDir)?.requireRebuild === true;
  // Generic: after repeated structural fails OR void-strategy escalation,
  // allow full rebuild of primary voids (not stacking patches on wrong primitive).
  if (
    !patchMode &&
    stage === "structural" &&
    (fails >= 2 || voidRebuild)
  ) {
    return;
  }

  if (!patchMode) {
    throw new Error(
      `【写后验收锁】验收未过 ${stage}：禁止整文件重写叠改。` +
        `只用 old_string+new_string 按 issues/fix 小步纠正一刀，改完立刻复验。` +
        (fails >= 3
          ? `已连续失败 ${fails} 次，先 unstick_img2blender_case 再改。`
          : ""),
    );
  }
}

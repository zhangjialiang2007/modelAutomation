/**
 * Gate: only treat img2blender case as "material pipeline finished"
 * when material vision passed AND work GLB looks real — never infer from
 * empty/missing todos on the root template pipeline-status.json.
 */
import fs from "node:fs";
import path from "node:path";

/** Empty Khronos shell / stub exports are ~100–200B; real buildings are >> this. */
export const MIN_DELIVERABLE_GLB_BYTES = 8_192;

export type MaterialReviewSnap = {
  pass: boolean;
  reviewedAt?: string;
};

export function readMaterialStageReview(
  caseRoot: string,
): MaterialReviewSnap | null {
  const matPath = path.join(
    caseRoot,
    "reviews",
    "stage-review-material.json",
  );
  if (!fs.existsSync(matPath)) return null;
  try {
    const d = JSON.parse(fs.readFileSync(matPath, "utf8")) as {
      pass?: boolean;
      reviewedAt?: string;
    };
    return {
      pass: d.pass === true,
      reviewedAt:
        typeof d.reviewedAt === "string" ? d.reviewedAt : undefined,
    };
  } catch {
    return null;
  }
}

export function workGlbByteSize(caseRoot: string): number {
  const glb = path.join(caseRoot, "exports", "model.glb");
  try {
    if (!fs.existsSync(glb)) return 0;
    return fs.statSync(glb).size;
  } catch {
    return 0;
  }
}

/**
 * True only when material stage-review passed and exports/model.glb is a
 * real asset (not an empty glTF stub).
 */
export function isMaterialPipelineComplete(caseRoot: string): boolean {
  const mat = readMaterialStageReview(caseRoot);
  if (!mat?.pass) return false;
  if (workGlbByteSize(caseRoot) < MIN_DELIVERABLE_GLB_BYTES) return false;
  return true;
}

/**
 * Auto-sync fired before material actually passed (or pushed a stub GLB).
 * Those marks must not block the first real completion sync/close.
 */
export function isPrematureAutoArtifactSync(params: {
  autoArtifactsSyncedAt?: string | null;
  caseRoot: string;
  deliverableGlbPath?: string | null;
}): boolean {
  const syncedAtRaw = params.autoArtifactsSyncedAt;
  if (!syncedAtRaw) return false;
  const syncedAt = Date.parse(syncedAtRaw);
  if (!Number.isFinite(syncedAt)) return true;

  const mat = readMaterialStageReview(params.caseRoot);
  if (mat?.pass && mat.reviewedAt) {
    const matAt = Date.parse(mat.reviewedAt);
    if (Number.isFinite(matAt) && matAt > syncedAt + 2_000) {
      return true;
    }
  }

  // Synced while material had not passed yet.
  if (!mat?.pass) return true;

  try {
    if (
      params.deliverableGlbPath &&
      fs.existsSync(params.deliverableGlbPath) &&
      fs.statSync(params.deliverableGlbPath).size < MIN_DELIVERABLE_GLB_BYTES
    ) {
      return true;
    }
  } catch {
    /* ignore */
  }

  const workSize = workGlbByteSize(params.caseRoot);
  if (workSize >= MIN_DELIVERABLE_GLB_BYTES && params.deliverableGlbPath) {
    try {
      if (fs.existsSync(params.deliverableGlbPath)) {
        const delSize = fs.statSync(params.deliverableGlbPath).size;
        if (delSize < MIN_DELIVERABLE_GLB_BYTES) return true;
        if (workSize > delSize * 2 && delSize < 64_000) return true;
      }
    } catch {
      /* ignore */
    }
  }

  return false;
}

/**
 * Blockout mass-assembly strategy (architecture-agnostic).
 *
 * Problem class: agents often build "one outline → slice to a shared tip/center"
 * when the reference is discrete volumes with readable gaps (segmented assembly).
 *
 * This module is intentionally narrow — not a full plan-brief / ring-recipe stack.
 * Also hosts blockout hard-release + short-iteration locks (likeness / mass-brief /
 * premature Boolean-detail) so stageReview can import without cycling blender.ts.
 */

import fs from "node:fs";
import path from "node:path";

export type MassAssembly =
  | "monolith"
  | "segmented"
  | "cluster"
  | "ring_continuous"
  | "unknown";

export type GapPolicy = "none" | "readable" | "tight" | "unknown";

/** IoU floor for blockout hard release (loose scorer alone is too soft). */
export const BLOCKOUT_HARD_IOU_MIN = 0.42;

export const MASS_BRIEF_REL = path.join("reviews", "mass-brief.json");
export const MASS_BRIEF_SCHEMA = "img2blender.mass-brief.v1";

export type MassBriefMass = {
  id: string;
  role?: string;
  count?: number;
  note?: string;
};

export type MassBriefV1 = {
  schema: string;
  assembly: MassAssembly;
  gapPolicy?: GapPolicy;
  masses: MassBriefMass[];
  notes?: string;
};

/** Minimal likeness fields for hard release (avoids importing blender.ts). */
export type BlockoutLikenessHardInput = {
  ok?: boolean;
  reasons?: string[];
  divineVerdict?: string | null;
  silhouetteIoU?: number | null;
  edgeOverlap?: number | null;
  objectness?: number | null;
};

const ASSEMBLY_SET = new Set<MassAssembly>([
  "monolith",
  "segmented",
  "cluster",
  "ring_continuous",
  "unknown",
]);

const GAP_SET = new Set<GapPolicy>(["none", "readable", "tight", "unknown"]);

export function assertMassAssembly(raw: string | null | undefined): MassAssembly {
  const n = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/-/g, "_");
  if (
    n === "segments" ||
    n === "multi_mass" ||
    n === "multi-mass" ||
    n === "拼合" ||
    n === "分段"
  ) {
    return "segmented";
  }
  if (n === "single" || n === "一体" || n === "整块") return "monolith";
  if (n === "campus" || n === "多栋" || n === "组团") return "cluster";
  if (
    n === "ring" ||
    n === "continuous_ring" ||
    n === "annulus" ||
    n === "连续环"
  ) {
    return "ring_continuous";
  }
  if (ASSEMBLY_SET.has(n as MassAssembly)) return n as MassAssembly;
  return "unknown";
}

export function assertGapPolicy(raw: string | null | undefined): GapPolicy {
  const n = String(raw || "")
    .trim()
    .toLowerCase();
  if (n === "gap" || n === "open" || n === "有缝" || n === "可读缝") {
    return "readable";
  }
  if (n === "closed" || n === "无缝" || n === "贴合") return "none";
  if (n === "narrow" || n === "窄缝") return "tight";
  if (GAP_SET.has(n as GapPolicy)) return n as GapPolicy;
  return "unknown";
}

export function parseMassAssemblyDeclaration(script: string): MassAssembly | null {
  const m = String(script || "").match(
    /MASS_ASSEMBLY\s*=\s*['"]([^'"]+)['"]/i,
  );
  return m ? assertMassAssembly(m[1]) : null;
}

export function parseGapPolicyDeclaration(script: string): GapPolicy | null {
  const m = String(script || "").match(/GAP_POLICY\s*=\s*['"]([^'"]+)['"]/i);
  return m ? assertGapPolicy(m[1]) : null;
}

export function parseMassCountDeclaration(script: string): number | null {
  const m = String(script || "").match(/MASS_COUNT\s*=\s*(\d+)/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : null;
}

/** Count named wing / petal / pavilion mass objects. */
export function countWingLikeMassObjects(script: string): number {
  const names = new Set<string>();
  const re =
    /['"](mass-(?:podium-)?(?:wing|petal|pavilion|wedge|segment)[^'"]*)['"]/gi;
  for (const m of String(script || "").matchAll(re)) {
    names.add(m[1].toLowerCase());
  }
  // Dynamic: 'mass-podium-wing-' + suffix
  if (
    /['"]mass-(?:podium-)?(?:wing|petal|wedge|segment)-['"]\s*\+/i.test(script)
  ) {
    const range = script.match(/for\s+\w+\s+in\s+(?:range\s*\(\s*(\d+)\s*\)|\[)/i);
    if (range?.[1]) return Math.max(names.size, Number(range[1]) || 0);
    // wings = [('south',...), ...] list length
    const list = script.match(
      /wings\s*=\s*\[([\s\S]*?)\]\s*\n(?:\s*center|\s*edges|\s*for)/i,
    );
    if (list) {
      const items = list[1].match(/\(\s*['"][^'"]+['"]\s*,/g);
      if (items?.length) return Math.max(names.size, items.length);
    }
  }
  return names.size;
}

/**
 * Detect "one outline → slice to shared tip/center" construction.
 * That is monolith-slicing disguised as multiple wing objects.
 */
export function detectTipCenterPetalSlice(script: string): {
  hit: boolean;
  reason: string;
} {
  const s = String(script || "");
  const tipJoin =
    /(?:rim|outer|plan|pts|poly|footprint|ring)\s*\+\s*\[\s*center\s*\]/i.test(
      s,
    ) ||
    /\[\s*center\s*\]\s*\+\s*(?:rim|outer|plan|pts)/i.test(s) ||
    /envelope\s*\(\s*['"][^'"]*wing[^'"]*['"][^)]*\+\s*\[\s*center\s*\]/i.test(
      s,
    ) ||
    /(?:prism|add_prism|extrude_plan)\s*\([^)]*\+\s*\[\s*center\s*\]/i.test(s);

  const sharedCenterAssign =
    /center\s*=\s*\(\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*\)/i.test(s) &&
    countWingLikeMassObjects(s) >= 3;

  const indexSliceOnOneOutline =
    /edges\s*=\s*\[[^\]]+\]/i.test(s) &&
    /for\s+\w+\s*,\s*\([^)]*\)\s+in\s+enumerate\s*\(\s*wings/i.test(s) &&
    /rim\s*=\s*\[.*plan\[/i.test(s);

  if (tipJoin || (sharedCenterAssign && (tipJoin || indexSliceOnOneOutline))) {
    return {
      hit: true,
      reason:
        "体块装配错误：检测到「一体轮廓→切到共心尖点」的花瓣切片（rim+[center] / 共用 center 挤多翼）。" +
        "参考若是多块独立体量+可读缝，须 MASS_ASSEMBLY='segmented'：每块各自完整外包络，禁止汇到一点。",
    };
  }
  if (indexSliceOnOneOutline && countWingLikeMassObjects(s) >= 3) {
    return {
      hit: true,
      reason:
        "体块装配错误：单圈 plan 按下标切片成多翼 = 一体成型再切开。" +
        "改为 MASS_ASSEMBLY='segmented'，每翼独立多边形（邻块之间留缝），禁止共享尖心。",
    };
  }
  return { hit: false, reason: "" };
}

export function assessMassAssemblyGate(params: {
  script: string;
  equipment?: boolean;
}): { ok: boolean; reasons: string[]; assembly: MassAssembly; gap: GapPolicy } {
  if (params.equipment) {
    return { ok: true, reasons: [], assembly: "unknown", gap: "unknown" };
  }
  const script = String(params.script || "");
  const passMatches = [
    ...script.matchAll(/\bSCULPT_PASS\s*=\s*['"]([^'"]+)['"]/gi),
  ];
  const lastPass = passMatches.length
    ? String(passMatches[passMatches.length - 1][1] || "").toLowerCase()
    : "blockout";
  const inBlockout = !lastPass || lastPass === "blockout";

  const assembly = parseMassAssemblyDeclaration(script) || "unknown";
  const gap = parseGapPolicyDeclaration(script) || "unknown";
  const wingN = countWingLikeMassObjects(script);
  const tip = detectTipCenterPetalSlice(script);
  const reasons: string[] = [];

  // Universal: tip-to-shared-center petal slice is never valid multi-mass clay.
  if (tip.hit) {
    reasons.push(tip.reason);
  }

  if (inBlockout && wingN >= 3 && assembly === "unknown") {
    reasons.push(
      `检测到 ${wingN} 个翼/瓣类 mass，但未声明 MASS_ASSEMBLY。` +
        "有缝分块 → 'segmented' + GAP_POLICY='readable'；真连续环 → 'ring_continuous'；单一体 → 'monolith'。" +
        "禁止不声明就用共心尖瓣切片。",
    );
  }

  if (
    inBlockout &&
    assembly === "segmented" &&
    gap === "none" &&
    wingN >= 3
  ) {
    reasons.push(
      "MASS_ASSEMBLY='segmented' 与 GAP_POLICY='none' 冲突：分段拼合须可读缝（GAP_POLICY='readable'），或改 ring_continuous/monolith。",
    );
  }

  return {
    ok: reasons.length === 0,
    reasons: [...new Set(reasons)].slice(0, 4),
    assembly,
    gap,
  };
}

/**
 * Hard blockout release: divine reject and/or low IoU must flip ok=false.
 * Scorer v3.2-loose often soft-passes these — that green-lit bad clay (e.g. ewe).
 */
export function assessBlockoutLikenessHardRelease(
  likeness: BlockoutLikenessHardInput,
): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const divine = String(likeness.divineVerdict || "")
    .trim()
    .toLowerCase();
  const iou = Number(likeness.silhouetteIoU);
  const hasIou = Number.isFinite(iou) && iou > 0;

  if (divine === "reject") {
    reasons.push(
      "体块剪影 divine reject：外包络/分体不像参考，禁止进结构；对照 renders/cmp-blockout.png 改 mass",
    );
  }
  if (hasIou && iou < BLOCKOUT_HARD_IOU_MIN) {
    reasons.push(
      `体块剪影 IoU=${iou.toFixed(3)} < ${BLOCKOUT_HARD_IOU_MIN}：主体重叠不够，禁止放行`,
    );
  }
  if (likeness.ok === false) {
    for (const r of (likeness.reasons || []).slice(0, 3)) {
      const s = String(r || "").trim();
      if (!s) continue;
      if (!reasons.some((x) => x.includes(s.slice(0, 28)))) reasons.push(s);
    }
    if (!reasons.length) reasons.push("体块剪影未过（likeness.ok=false）");
  }
  return { ok: reasons.length === 0, reasons: [...new Set(reasons)].slice(0, 4) };
}

function lastSculptPass(script: string): string {
  const passMatches = [
    ...String(script || "").matchAll(/\bSCULPT_PASS\s*=\s*['"]([^'"]+)['"]/gi),
  ];
  return passMatches.length
    ? String(passMatches[passMatches.length - 1][1] || "")
        .trim()
        .toLowerCase()
    : "blockout";
}

export function loadMassBrief(caseDir: string): MassBriefV1 | null {
  const full = path.join(path.resolve(caseDir), MASS_BRIEF_REL);
  if (!fs.existsSync(full)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as Partial<MassBriefV1>;
    const masses = Array.isArray(raw.masses)
      ? raw.masses
          .map((m) => ({
            id: String((m as MassBriefMass)?.id || "").trim(),
            role: (m as MassBriefMass)?.role
              ? String((m as MassBriefMass).role)
              : undefined,
            count:
              typeof (m as MassBriefMass)?.count === "number"
                ? Number((m as MassBriefMass).count)
                : undefined,
            note: (m as MassBriefMass)?.note
              ? String((m as MassBriefMass).note)
              : undefined,
          }))
          .filter((m) => m.id)
      : [];
    if (!masses.length) return null;
    const assembly = assertMassAssembly(String(raw.assembly || "unknown"));
    const gapPolicy = raw.gapPolicy
      ? assertGapPolicy(String(raw.gapPolicy))
      : undefined;
    return {
      schema: String(raw.schema || MASS_BRIEF_SCHEMA),
      assembly,
      gapPolicy,
      masses,
      notes: raw.notes ? String(raw.notes) : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Before multi-mass clay: require mass-brief.json OR MASS_ASSEMBLY+MASS_COUNT.
 */
export function assessMassBriefGate(params: {
  script: string;
  caseDir: string;
  equipment?: boolean;
}): { ok: boolean; reasons: string[]; brief: MassBriefV1 | null } {
  if (params.equipment) {
    return { ok: true, reasons: [], brief: null };
  }
  const script = String(params.script || "");
  const pass = lastSculptPass(script);
  if (pass && pass !== "blockout") {
    return { ok: true, reasons: [], brief: loadMassBrief(params.caseDir) };
  }

  const assembly = parseMassAssemblyDeclaration(script) || "unknown";
  const wingN = countWingLikeMassObjects(script);
  const needsBrief =
    wingN >= 3 || assembly === "segmented" || assembly === "cluster";
  if (!needsBrief) {
    return { ok: true, reasons: [], brief: loadMassBrief(params.caseDir) };
  }

  const brief = loadMassBrief(params.caseDir);
  const reasons: string[] = [];
  if (brief && brief.masses.length >= 2) {
    if (
      assembly !== "unknown" &&
      brief.assembly !== "unknown" &&
      brief.assembly !== assembly
    ) {
      reasons.push(
        `mass-brief.assembly=${brief.assembly} 与脚本 MASS_ASSEMBLY=${assembly} 不一致`,
      );
    }
    return {
      ok: reasons.length === 0,
      reasons,
      brief,
    };
  }

  const count = parseMassCountDeclaration(script) || 0;
  if (assembly !== "unknown" && count >= 2) {
    return { ok: true, reasons: [], brief };
  }

  reasons.push(
    "体块前须写出 reviews/mass-brief.json（分块清单：每块 id/role）或在脚本声明 MASS_ASSEMBLY + MASS_COUNT≥2；先拆单再堆盒子",
  );
  return { ok: false, reasons, brief };
}

/**
 * Blockout short-iteration lock: no Boolean openings, materials, or detail spam.
 */
export function detectPrematureBlockoutDetail(script: string): {
  hit: boolean;
  reason: string;
} {
  const s = String(script || "");
  const pass = lastSculptPass(s);
  if (pass && pass !== "blockout") return { hit: false, reason: "" };

  if (
    /boolean_difference|BOOLEAN|modifier_apply\s*\(\s*['"]BOOLEAN/i.test(s) &&
    /cutter|recess|void|window|door|opening|inset/i.test(s)
  ) {
    return {
      hit: true,
      reason:
        "体块档禁止 Boolean 开洞/凹进；先过体块 likeness，结构档再挖",
    };
  }
  if (
    /ShaderNodeTexImage|load_image_mat|images\.load\s*\(|paint_facade|TEX_IMAGE/i.test(
      s,
    )
  ) {
    return {
      hit: true,
      reason: "体块档禁止挂材质/贴图；材质留给 material-pass",
    };
  }
  const detailHits = (
    s.match(
      /\b(?:detail-|fitout-|facade-glass|roof-fold|mullion|railing|curtain-wall)/gi,
    ) || []
  ).length;
  if (detailHits >= 3) {
    return {
      hit: true,
      reason:
        "体块档细部节点过多（detail/fitout/幕墙等）；先锁 mass 外包络，细部留给 form-refinement",
    };
  }
  return { hit: false, reason: "" };
}

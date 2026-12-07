import fs from "node:fs";
import path from "node:path";
import OpenAI from "openai";
import type { LlmConfig } from "../types";
import { fileToLlmDataUrl } from "./llmImageShrink";

export const STRUCTURAL_PARTS_SCHEMA = "img2thingjs.structural-parts.v1" as const;
export const STRUCTURAL_PARTS_REL = "reviews/structural-parts.json";

export type StructuralMassItem = {
  id: string;
  kind: string;
  present: boolean;
  required?: boolean;
  layered?: boolean;
  note?: string;
};

export type StructuralProtrusionKind =
  | "cantilever"
  | "proud-frame"
  | "parapet"
  | "canopy";

export type StructuralCueItem = {
  cueId: string;
  axis: "+Z" | "-Z" | "+X" | "-X" | string;
  elevation: string;
  required: boolean;
  description?: string;
  source?: string;
};

export type StructuralPartsV1 = {
  schema: typeof STRUCTURAL_PARTS_SCHEMA | string;
  case: string;
  authority: string;
  derivedAt?: string;
  massingAuthority?: string;
  orientation?: Record<string, string>;
  massList: StructuralMassItem[];
  cueOwnership: StructuralCueItem[];
  recessHints?: {
    minRatio?: number;
    dualAxis?: boolean;
    front?: boolean;
    rear?: boolean;
  };
  /**
   * How primary voids/recesses are organized on the photo (not a building-type label).
   * Borrowed from Blender void-brief: guides structural craft, not a % quota.
   * none = flat facade / no measurable void organization.
   */
  voidOrganization?:
    | "continuous_band"
    | "local_openings"
    | "storey_setback"
    | "courtyard"
    | "mixed"
    | "none";
  /**
   * Photo-measurable proud volumes inside frozen EXT (outer skin stays at AABB;
   * inner / ground / curtain set back). Optional on old manifests.
   */
  protrusionHints?: {
    required?: boolean;
    kinds?: StructuralProtrusionKind[];
    /** Proud depth as fraction of envelope D (or W for side frames). */
    minRatio?: number;
    front?: boolean;
    rear?: boolean;
  };
  /** Frozen editor AABB / boxes — sizes in notes must be ratios of these, not free absolute meters. */
  envelope?: CaseEnvelopeSummary;
  forbiddenInventions?: string[];
  notes?: string;
};

export type CaseEnvelopeBox = {
  id: string;
  w: number;
  h: number;
  d: number;
  position?: [number, number, number];
};

export type CaseEnvelopeSummary = {
  source: "editor-scene" | "factory" | "unknown";
  boxes: CaseEnvelopeBox[];
  /** Overall AABB of editor boxes (Y-up: W×H×D). */
  aabb?: { w: number; h: number; d: number; cx: number; cy: number; cz: number };
};

/** Read frozen editor masses so structural ratios bind to scene scale. */
export function loadCaseEnvelopeSummary(
  caseDirPath: string,
): CaseEnvelopeSummary | null {
  const scenePath = path.join(caseDirPath, "intake", "editor-scene.json");
  if (fs.existsSync(scenePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(scenePath, "utf8")) as {
        objects?: Array<{
          id?: string;
          w?: number;
          h?: number;
          d?: number;
          position?: number[];
        }>;
      };
      const boxes: CaseEnvelopeBox[] = (raw.objects || [])
        .filter((o) => typeof o.w === "number" && typeof o.h === "number")
        .map((o) => ({
          id: String(o.id || "box"),
          w: Number(o.w),
          h: Number(o.h),
          d: Number(o.d ?? 0),
          position: Array.isArray(o.position)
            ? ([
                Number(o.position[0] || 0),
                Number(o.position[1] || 0),
                Number(o.position[2] || 0),
              ] as [number, number, number])
            : undefined,
        }));
      if (boxes.length) {
        return { source: "editor-scene", boxes, aabb: aabbFromBoxes(boxes) };
      }
    } catch {
      /* fall through */
    }
  }

  const factoryPath = path.join(caseDirPath, "src", "createThingModel.js");
  if (!fs.existsSync(factoryPath)) return null;
  const content = fs.readFileSync(factoryPath, "utf8");
  const boxes = parseMassBoxesFromFactoryContent(content);
  if (!boxes.length) return null;
  return { source: "factory", boxes, aabb: aabbFromBoxes(boxes) };
}

/** Parse mass-/box- volumes from factory (positional Box, object Box, or box() helper). */
export function parseMassBoxesFromFactoryContent(
  content: string,
): CaseEnvelopeBox[] {
  const boxes: CaseEnvelopeBox[] = [];
  const push = (
    id: string,
    w: number,
    h: number,
    d: number,
    position?: [number, number, number],
  ) => {
    if (!/^(box-|mass-|site-pad)/i.test(id)) return;
    if (/^cue-|^facade-|^relief-/i.test(id)) return;
    if (!(w > 0 && h > 0 && d > 0)) return;
    boxes.push({ id, w, h, d, position });
  };

  // new THING.Box(w, h, d, { name: 'mass-…', position: [x,y,z] })
  const rePos =
    /new\s+THING\.Box\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*\{([\s\S]*?)\}\s*\)/gi;
  let m: RegExpExecArray | null;
  while ((m = rePos.exec(content))) {
    const body = m[4] || "";
    const id = body.match(/name:\s*['"]([^'"]+)['"]/i)?.[1];
    if (!id) continue;
    const posM = body.match(
      /position:\s*\[\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\]/,
    );
    push(
      id,
      Number(m[1]),
      Number(m[2]),
      Number(m[3]),
      posM
        ? [Number(posM[1]), Number(posM[2]), Number(posM[3])]
        : undefined,
    );
  }

  // new THING.Box({ name, width, height, depth, position })
  const reObj = /new\s+THING\.Box\(\s*\{([\s\S]*?)\}\s*\)/gi;
  while ((m = reObj.exec(content))) {
    const body = m[1] || "";
    const id = body.match(/name:\s*['"]([^'"]+)['"]/i)?.[1];
    if (!id) continue;
    const w = Number(body.match(/width:\s*([\d.]+)/i)?.[1]);
    const h = Number(body.match(/height:\s*([\d.]+)/i)?.[1]);
    const d = Number(body.match(/depth:\s*([\d.]+)/i)?.[1]);
    const posM = body.match(
      /position:\s*\[\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\]/,
    );
    push(
      id,
      w,
      h,
      d,
      posM
        ? [Number(posM[1]), Number(posM[2]), Number(posM[3])]
        : undefined,
    );
  }

  // box('mass-…', w, h, d, x, y, z) helper
  const reHelper =
    /\bbox\(\s*['"]([^'"]+)['"]\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/gi;
  while ((m = reHelper.exec(content))) {
    push(m[1], Number(m[2]), Number(m[3]), Number(m[4]), [
      Number(m[5]),
      Number(m[6]),
      Number(m[7]),
    ]);
  }

  return boxes;
}

/** ≥2 labeled elevations (front/rear/left/right) → multi-view blockout mode. */
export function isMultiViewBlockoutCase(caseDirPath: string): boolean {
  return listEvidenceElevations(caseDirPath).length >= 2;
}

/**
 * Blockout strategy copy: single-image focuses H/W silhouette;
 * multi-view adds equal-elevation depth rules.
 */
export function blockoutStrategyCopy(caseDirPath: string): {
  multiView: boolean;
  elevations: string[];
  /** One-liner for continue / empty-scene prompts. */
  rule: string;
  /** Short nudge when blockoutTodo. */
  failNudge: string;
  /** IMG2_CONTINUE attach note. */
  attachNote: string;
} {
  const elevations = listEvidenceElevations(caseDirPath);
  const multiView = elevations.length >= 2;
  if (multiView) {
    const elevLabel = elevations.join("+");
    return {
      multiView: true,
      elevations,
      rule: `多视角平等（${elevLabel}）：相机须 Orthographic；正/背定宽与分段，左/右定进深与翼楼。体块=整体外包络 only（禁斜退台/螺旋廊/主凹/cue）；硬门禁=相机+几何；剪影仅软提示。`,
      failNudge:
        "体块未过：先锁 Orthographic；再正/背定宽、左/右定进深；禁止透视下拧盒子；禁止提前挖退台。剪影不硬拦。",
      attachNote: `已附带多视角证据（${elevLabel}）。过关=Orthographic + 进深几何；体块禁主退台；剪影不硬拦。`,
    };
  }
  return {
    multiView: false,
    elevations,
    rule: "单图体块=Orthographic+几何+透视消解：同檐口、同排尺度接近；禁台阶/细条；也禁克隆 N 栋同尺寸孤立盒。先还原连续/转角整体外包络；主退台/斜向退台/螺旋廊留给结构；并推理背面外包络（不做背面主凹）。",
    failNudge:
      "体块未过：先 Orthographic；勿台阶/细条，也勿 for 克隆三栋装透视；按参考做连续或贴边分段整体外包络；主退台/斜向退台/主凹留给结构；禁止背面完全不像同一栋。",
    attachNote:
      "单图：同檐口+同尺度；体块只外包络；须推理背面外包络；禁止只做正面；禁止提前挖退台。",
  };
}

/** Drop multi-view depth hints when the case only has one elevation photo. */
export function filterBlockoutFixHintsForEvidence(
  caseDirPath: string,
  hints: string[],
): string[] {
  if (isMultiViewBlockoutCase(caseDirPath)) return hints;
  const out = hints.filter(
    (h) =>
      !/left\/right|正\/背|侧立面|多视角平等|进深与翼楼|禁止只摹第一张做成薄板/i.test(
        h,
      ),
  );
  const head =
    "单图：透视消解＝同檐口+同排尺度接近；禁台阶/细条/同尺寸克隆排屋；先连续或贴边分段；细针侧影加厚 D；并推理背面主母题写入 mass。";
  if (!out.some((h) => /单图|高宽比|cmp-blockout/i.test(h))) {
    return [head, ...out];
  }
  return out.length ? out : [head];
}

/**
 * Multi-view blockout mass check (ThingJS + Blender).
 * Likeness only scores captureView silhouette — side/front photos must still
 * drive footprint depth and secondary volumes before leaving blockout.
 */
export function assessBlockoutMultiViewMass(params: {
  caseDirPath: string;
  aabb?: { w: number; h: number; d: number } | null;
  /** Factory / build_scene source — used to detect single-elevation-only naming. */
  scriptContent?: string;
}): { ok: boolean; issues: string[]; fixHints: string[] } {
  const elevs = listEvidenceElevations(params.caseDirPath);
  if (elevs.length < 2) return { ok: true, issues: [], fixHints: [] };

  const issues: string[] = [];
  const fixHints: string[] = [];
  const hasSide = elevs.includes("left") || elevs.includes("right");
  const hasFace = elevs.includes("front") || elevs.includes("rear");
  const aabb = params.aabb;
  const elevLabel = elevs.join("+");

  if (hasSide && hasFace && aabb && aabb.w > 1 && aabb.h > 1 && aabb.d > 0) {
    const dw = aabb.d / aabb.w;
    const dh = aabb.d / aabb.h;
    // Capture-only extrusion: front/rear photo extruded into a paper-thin slab
    // while left/right evidence exists for real depth.
    if (dw < 0.28) {
      issues.push(
        `多视角体块进深过薄 D/W=${dw.toFixed(2)}（证据面=${elevLabel}）`,
      );
      fixHints.push(
        "有 left/right 图时须按侧立面定进深 D：加厚主体/翼楼，禁止只摹对齐视口做成薄板。",
      );
    }
    if (dh < 0.18) {
      issues.push(
        `多视角体块相对高度过薄 D/H=${dh.toFixed(2)}（证据面=${elevLabel}）`,
      );
      fixHints.push(
        "对照 left/right 照片的纵深比例加厚体块，勿把侧立面当成正面薄片。",
      );
    }
  }

  const src = String(params.scriptContent || "");
  if (src && hasSide && hasFace) {
    // ThingJS ±X/±Z or Blender mass names / depth comments all count.
    const mentionsSide =
      /left|right|west|east|\-X|\+X|侧|翼|annex|flank|depth|进深/i.test(src);
    const mentionsFace =
      /front|rear|back|south|north|\+Z|\-Z|正|背|portal|entrance|facade/i.test(
        src,
      );
    if (!mentionsSide) {
      issues.push("多视角体块脚本未体现侧立面分体/命名（left/right）");
      fixHints.push(
        "结合 left/right 证据写侧翼/进深相关 mass；注释写明各向依据。",
      );
    }
    if (!mentionsFace) {
      issues.push("多视角体块脚本未体现正/背立面依据（front/rear）");
      fixHints.push("结合 front/rear 证据写主立面分段或凹进，勿只做单向外挤。");
    }
  }

  fixHints.unshift(
    `多视角平等证据（${elevLabel}）：正/背定宽与立面，左/右定进深；likeness 只锁对齐视口，不能代替侧图。`,
  );

  return { ok: issues.length === 0, issues, fixHints };
}

function aabbFromBoxes(boxes: CaseEnvelopeBox[]): CaseEnvelopeSummary["aabb"] {
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  for (const b of boxes) {
    const cx = b.position?.[0] ?? 0;
    const cy = b.position?.[1] ?? b.h / 2;
    const cz = b.position?.[2] ?? 0;
    minX = Math.min(minX, cx - b.w / 2);
    maxX = Math.max(maxX, cx + b.w / 2);
    minY = Math.min(minY, cy - b.h / 2);
    maxY = Math.max(maxY, cy + b.h / 2);
    minZ = Math.min(minZ, cz - b.d / 2);
    maxZ = Math.max(maxZ, cz + b.d / 2);
  }
  if (!Number.isFinite(minX)) return undefined;
  return {
    w: maxX - minX,
    h: maxY - minY,
    d: maxZ - minZ,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
    cz: (minZ + maxZ) / 2,
  };
}

export type PartsMatchResult = {
  ok: boolean;
  missingMass: string[];
  missingCues: string[];
  recessFail: boolean;
  layeredFail: boolean;
  protrusionFail: boolean;
  reasons: string[];
  /** Non-blocking hints — do not fail the gate. */
  softWarnings: string[];
};

const PROTRUSION_KIND_RES: Record<StructuralProtrusionKind, RegExp> = {
  cantilever:
    /cantilever|overhang|soffit|undercroft|raised-wing|pilotis|bearing-slab/i,
  "proud-frame":
    /perimeter-return|proud-frame|proud-pier|frame-return|outer-pier|outer-frame|lip(?!-)|\blip\b/i,
  parapet: /parapet|coping|roof-lip|roof-edge|crown-lip|roof-return|rim/i,
  canopy: /canopy|eave|awning|soffit/i,
};

/** Geometric leftovers that read as proud volume even without kind keywords. */
function factoryHasProudGeometry(factoryContent: string): boolean {
  const src = String(factoryContent || "");
  const hasUndercroft =
    /undercroft|RECESS\s*=|D\s*-\s*RECESS|EXT\.D\s*-\s*RECESS/i.test(src) &&
    /soffit|overhang|pilotis|cantilever|bearing-slab/i.test(src);
  const hasFrame =
    /perimeter-return|proud-frame|frameW|returnW|inset.*frame|frame.*inset/i.test(
      src,
    );
  const hasParapet = /parapet|rimH|roof-lip|coping/i.test(src);
  return hasUndercroft || hasFrame || hasParapet;
}

export function factoryHasProtrusionKind(
  factoryContent: string,
  kind: StructuralProtrusionKind,
): boolean {
  const re = PROTRUSION_KIND_RES[kind];
  if (!re) return false;
  return re.test(factoryContent);
}

export function structuralPartsFullPath(caseDirPath: string): string {
  return path.join(caseDirPath, ...STRUCTURAL_PARTS_REL.split("/"));
}

export function loadStructuralParts(
  caseDirPath: string,
): StructuralPartsV1 | null {
  const full = structuralPartsFullPath(caseDirPath);
  if (!fs.existsSync(full)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as StructuralPartsV1;
    if (!raw || !Array.isArray(raw.massList) || !Array.isArray(raw.cueOwnership)) {
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

export function saveStructuralParts(
  caseDirPath: string,
  parts: StructuralPartsV1,
): string {
  const full = structuralPartsFullPath(caseDirPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  const normalized: StructuralPartsV1 = {
    ...parts,
    schema: STRUCTURAL_PARTS_SCHEMA,
    derivedAt: parts.derivedAt || new Date().toISOString(),
  };
  fs.writeFileSync(full, JSON.stringify(normalized, null, 2), "utf8");
  return STRUCTURAL_PARTS_REL;
}

export function validateStructuralPartsShape(
  raw: unknown,
): { ok: true; parts: StructuralPartsV1 } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "structural-parts 必须是 JSON 对象" };
  }
  const p = raw as StructuralPartsV1;
  if (!Array.isArray(p.massList) || p.massList.length < 1) {
    return { ok: false, error: "massList 不能为空" };
  }
  if (!Array.isArray(p.cueOwnership)) {
    return { ok: false, error: "cueOwnership 必须是数组（可为空，若参考图无 cue）" };
  }
  const presentMass = p.massList.filter((m) => m.present);
  if (presentMass.length < 1) {
    return { ok: false, error: "massList 至少一项 present:true" };
  }
  return { ok: true, parts: p };
}

function extractQuotedNames(content: string, prefix: string): string[] {
  const re = new RegExp(`['"](${prefix}[\\w-]*)['"]`, "gi");
  const set = new Set<string>();
  for (const m of content.matchAll(re)) {
    set.add(m[1].toLowerCase());
  }
  return [...set];
}

function patternMatches(pattern: string, names: string[]): boolean {
  const p = pattern.trim().toLowerCase();
  if (!p) return false;
  if (p.endsWith("*")) {
    const stem = p.slice(0, -1);
    return names.some((n) => n === stem || n.startsWith(stem));
  }
  return names.some((n) => n === p || n.startsWith(p + "-") || n.startsWith(p));
}

/** Soft stem match: mass-tower-shaft ≈ mass-left-tower / mass-tower-*. */
function semanticMassMatch(
  id: string,
  names: string[],
  kind?: string,
): boolean {
  if (patternMatches(id, names)) return true;
  const idL = id.toLowerCase();
  const kindL = String(kind || "").toLowerCase();
  const stems: string[] = [];
  if (/tower|shaft/.test(idL) || /shaft|tower/.test(kindL)) {
    stems.push("tower", "shaft");
  }
  if (/wing|raised/.test(idL) || /wing|main/.test(kindL)) stems.push("wing");
  if (
    /podium|base|undercroft|ground/.test(idL) ||
    /podium|undercroft|base/.test(kindL)
  ) {
    stems.push("podium", "undercroft", "ground", "base");
  }
  if (
    /link|junction|connector|recessed/.test(idL) ||
    /connector|link/.test(kindL)
  ) {
    stems.push("link", "junction", "connector");
  }
  if (/pavilion|annex/.test(idL) || /pavilion|annex/.test(kindL)) {
    stems.push("pavilion", "annex");
  }
  if (/crown/.test(idL) || /crown/.test(kindL)) stems.push("crown");
  if (!stems.length) return false;
  return names.some((n) => stems.some((s) => n.includes(s)));
}

/** Soft cue match: cue-front-pilotis* ≈ cue-undercroft-supports / pilotis in source. */
function semanticCueMatch(
  cueId: string,
  cueNames: string[],
  factoryContent: string,
): boolean {
  if (patternMatches(cueId, cueNames)) return true;
  const id = cueId.toLowerCase().replace(/\*$/, "");
  const src = factoryContent;
  if (/pilotis|column|support|colonnade/.test(id)) {
    return (
      cueNames.some((n) => /pilotis|column|support|colonnade/.test(n)) ||
      /pilotis|cue-col|colonnade|support/i.test(src)
    );
  }
  if (/soffit|overhang|cantilever/.test(id)) {
    return (
      cueNames.some((n) => /soffit|overhang|cantilever/.test(n)) ||
      /soffit|overhang|cantilever/i.test(src)
    );
  }
  if (/parapet|roof/.test(id)) {
    return (
      cueNames.some((n) => /parapet|roof-lip|roof-edge|rim/.test(n)) ||
      /parapet|roof-lip|rimH/i.test(src)
    );
  }
  if (/perimeter|return|proud|frame/.test(id)) {
    return (
      cueNames.some((n) => /perimeter|return|proud|frame/.test(n)) ||
      /perimeter-return|proud-frame|returnW|frameW/i.test(src)
    );
  }
  if (/void|recess|indent/.test(id)) {
    return (
      cueNames.some((n) => /void|recess|indent/.test(n)) ||
      /RECESS|undercroft|inset/i.test(src)
    );
  }
  const tokens = id.split(/[-_]/).filter((t) => t.length >= 4);
  if (
    tokens.length &&
    cueNames.some((n) => tokens.filter((t) => n.includes(t)).length >= 2)
  ) {
    return true;
  }
  return false;
}

export function matchFactoryToParts(
  factoryContent: string,
  parts: StructuralPartsV1,
  opts: {
    shaftRecessRatio: number;
    dualAxisRecess: boolean;
    structuralLayeredPodium: boolean;
  },
): PartsMatchResult {
  const massNames = extractQuotedNames(factoryContent, "mass-");
  const cueNames = extractQuotedNames(factoryContent, "cue-");
  const missingMass: string[] = [];
  const missingCues: string[] = [];
  const reasons: string[] = [];
  const softWarnings: string[] = [];

  for (const m of parts.massList) {
    if (!m.present) continue;
    const required = m.required !== false;
    if (!required) continue;
    if (!semanticMassMatch(m.id, massNames, m.kind)) {
      missingMass.push(m.id);
    }
  }

  let requiredCueCount = 0;
  let matchedCueCount = 0;
  for (const c of parts.cueOwnership) {
    if (!c.required) continue;
    requiredCueCount += 1;
    if (semanticCueMatch(c.cueId, cueNames, factoryContent)) {
      matchedCueCount += 1;
    } else {
      missingCues.push(`${c.cueId}@${c.axis || c.elevation}`);
    }
  }

  const hints = parts.recessHints;
  const bothAxesAbsent = hints?.front === false && hints?.rear === false;
  const minRatio =
    typeof hints?.minRatio === "number" ? hints.minRatio : undefined;
  const recessMentioned =
    Boolean(hints) &&
    !bothAxesAbsent &&
    typeof minRatio === "number" &&
    minRatio > 0 &&
    (hints?.front === true ||
      hints?.rear === true ||
      (hints?.front !== false && hints?.rear !== false));
  // Recess depth is NEVER a hard gate — only soft coaching. Invented
  // minRatio:0.12 from derive must not stall structural→form.
  const recessShallow =
    recessMentioned &&
    typeof minRatio === "number" &&
    opts.shaftRecessRatio + 1e-9 < minRatio;
  if (recessShallow) {
    softWarnings.push(
      `凹进提示(软，不拦): ≈${(opts.shaftRecessRatio * 100).toFixed(1)}% < 清单 ${((minRatio as number) * 100).toFixed(0)}%；按参考决定是否加深，禁止为过门禁空转 inset`,
    );
  }

  const dualMissing =
    recessMentioned && Boolean(hints?.dualAxis) && !opts.dualAxisRecess;
  if (dualMissing) {
    softWarnings.push(
      "清单写了前后双向凹进(软，不拦)：仅当参考真有双面退进时再补，禁止为过门禁硬加",
    );
  }

  const needsLayered = parts.massList.some(
    (m) => m.present && m.layered && m.required !== false,
  );
  const layeredFail = needsLayered && !opts.structuralLayeredPodium;

  if (missingMass.length) {
    reasons.push(`缺 mass: ${missingMass.join(", ")}`);
  }

  if (missingCues.length) {
    const halfMissing =
      requiredCueCount > 0 && matchedCueCount < requiredCueCount * 0.5;
    if (matchedCueCount === 0 || halfMissing) {
      reasons.push(`缺 cue: ${missingCues.join(", ")}`);
    } else {
      softWarnings.push(
        `部分 cue 未精确对齐（已语义匹配 ${matchedCueCount}/${requiredCueCount}）: ${missingCues.slice(0, 3).join(", ")}`,
      );
    }
  }
  if (layeredFail) {
    reasons.push("清单要求分层裙楼（mass-podium-low/mid/glass 等）");
  }

  const ph = parts.protrusionHints;
  const protrusionKinds = (ph?.kinds || []).filter(
    (k): k is StructuralProtrusionKind =>
      k === "cantilever" ||
      k === "proud-frame" ||
      k === "parapet" ||
      k === "canopy",
  );
  const protrusionRequired =
    ph?.required === true || protrusionKinds.length > 0;
  const matchedKinds = protrusionKinds.filter((k) =>
    factoryHasProtrusionKind(factoryContent, k),
  );
  const anyProud =
    matchedKinds.length > 0 || factoryHasProudGeometry(factoryContent);
  const protrusionFail = protrusionRequired && !anyProud;
  if (protrusionFail) {
    softWarnings.push(
      "凸出提示(软，不拦): 参考/清单有出挑或外框，factory 未见凸几何；按参考补凸，禁止整段 inset 把该凸做成凹",
    );
  } else if (
    protrusionRequired &&
    protrusionKinds.length &&
    matchedKinds.length < protrusionKinds.length
  ) {
    const miss = protrusionKinds.filter((k) => !matchedKinds.includes(k));
    softWarnings.push(
      `凸出 kinds 未全覆盖（软）: 缺 ${miss.join(", ")}；已有可读凸出几何则放行`,
    );
  }
  // Recess without matching proud read when photos asked for protrusion → likely 凸→凹 mistake.
  if (
    protrusionRequired &&
    !anyProud &&
    opts.shaftRecessRatio >= 0.06
  ) {
    softWarnings.push(
      `疑似把凸做成凹(软，不拦): 已有凹进≈${(opts.shaftRecessRatio * 100).toFixed(0)}% 但缺凸几何；对照参考保留外皮出挑/外框，勿只加深 RECESS`,
    );
  }

  for (const m of parts.massList) {
    if (m.present) continue;
    if (patternMatches(m.id, massNames)) {
      reasons.push(`参考图无此体量却建了: ${m.id}`);
    }
  }

  return {
    ok: reasons.length === 0,
    missingMass,
    missingCues,
    // Report-only: never blocks ok / structural advance.
    recessFail: recessShallow || dualMissing,
    layeredFail,
    protrusionFail,
    reasons,
    softWarnings,
  };
}

export type CaseImageInput = { url: string; name?: string };

/** Elevation keys used as equal evidence (not “secondary”). */
export const EVIDENCE_ELEVATIONS = ["front", "rear", "left", "right"] as const;
export type EvidenceElevation = (typeof EVIDENCE_ELEVATIONS)[number];

export type CaseEvidenceImage = CaseImageInput & {
  viewpoint: string;
  relPath: string;
  /** True if this file is the capture-lock viewport (reference.png). */
  isCaptureView?: boolean;
};

type ManifestView = {
  id?: string;
  path?: string;
  file?: string;
  role?: string;
  viewpoint?: string;
};

function normalizeViewpoint(raw: string): string {
  const v = String(raw || "")
    .trim()
    .toLowerCase();
  if (!v) return "secondary";
  if (/^(front|zheng|main|primary)$/.test(v)) return "front";
  if (/^(rear|back|hou)$/.test(v)) return "rear";
  if (/^(left|zuo)$/.test(v)) return "left";
  if (/^(right|you)$/.test(v)) return "right";
  if (/^(side)$/.test(v)) return "left";
  if (/^(iso|oblique|axon)$/.test(v)) return "iso";
  return v;
}

function viewpointFromStem(stem: string): string | null {
  const s = stem.toLowerCase();
  if (/(^|[_-])(front|zheng|main)([_-]|$)/.test(s)) return "front";
  if (/(^|[_-])(rear|back|hou)([_-]|$)/.test(s)) return "rear";
  if (/(^|[_-])(left|zuo)([_-]|$)/.test(s)) return "left";
  if (/(^|[_-])(right|you)([_-]|$)/.test(s)) return "right";
  if (/(^|[_-])(side)([_-]|$)/.test(s)) return "left";
  if (/(^|[_-])(iso|oblique)([_-]|$)/.test(s)) return "iso";
  return null;
}

function readReferencesManifest(caseDirPath: string): {
  views: ManifestView[];
  captureRel: string;
} {
  const manPath = path.join(caseDirPath, "references.json");
  let views: ManifestView[] = [];
  if (fs.existsSync(manPath)) {
    try {
      const j = JSON.parse(fs.readFileSync(manPath, "utf8")) as {
        views?: ManifestView[];
        primaryId?: string;
      };
      views = Array.isArray(j.views) ? j.views : [];
    } catch {
      views = [];
    }
  }
  return { views, captureRel: "reference.png" };
}

/**
 * Distinct elevation evidence on disk (front/rear/left/right).
 * Each labeled viewpoint with a real file counts — including captureView when
 * its viewpoint is rear/left/right (not only front). Multi-view gates fire
 * only when ≥2 elevations are present; a lone capture never invents other faces.
 */
export function listEvidenceElevations(caseDirPath: string): EvidenceElevation[] {
  const found = new Set<EvidenceElevation>();
  const { views } = readReferencesManifest(caseDirPath);
  const captureFull = path.join(caseDirPath, "reference.png");
  const captureReal =
    fs.existsSync(captureFull) && fs.statSync(captureFull).size >= 2_000;

  for (const view of views) {
    const vp = normalizeViewpoint(String(view.viewpoint || view.role || ""));
    if (!EVIDENCE_ELEVATIONS.includes(vp as EvidenceElevation)) continue;
    const rel = String(view.path || view.file || "").replace(/\\/g, "/");
    if (!rel) continue;
    const full = path.join(caseDirPath, rel);
    if (!fs.existsSync(full) || fs.statSync(full).size < 2_000) continue;
    found.add(vp as EvidenceElevation);
  }

  const refsDir = path.join(caseDirPath, "references");
  if (fs.existsSync(refsDir)) {
    for (const f of fs.readdirSync(refsDir)) {
      if (!/\.(png|jpe?g|webp)$/i.test(f)) continue;
      const full = path.join(refsDir, f);
      if (fs.statSync(full).size < 2_000) continue;
      const vp = viewpointFromStem(path.parse(f).name);
      if (vp && EVIDENCE_ELEVATIONS.includes(vp as EvidenceElevation)) {
        found.add(vp as EvidenceElevation);
      }
    }
  }

  // Capture as front when labeled front/iso/primary (default capture convention).
  // Explicit rear/left/right on primary already counted in the views loop above.
  if (captureReal) {
    const primaryView = views.find(
      (v) =>
        String(v.role || "") === "primary" ||
        String(v.path || v.file || "").replace(/\\/g, "/") === "reference.png",
    );
    const pVp = normalizeViewpoint(
      String(primaryView?.viewpoint || "front"),
    );
    if (pVp === "front" || pVp === "iso" || pVp === "primary" || !primaryView) {
      found.add("front");
    } else if (EVIDENCE_ELEVATIONS.includes(pVp as EvidenceElevation)) {
      found.add(pVp as EvidenceElevation);
    }
  }

  return EVIDENCE_ELEVATIONS.filter((e) => found.has(e));
}

const ELEVATION_ORDER = ["front", "rear", "left", "right", "iso"] as const;

/**
 * Load equal evidence images for vision (structure/form/material).
 * Prefers references.json viewpoints; labels each as `[front] path`.
 * `reference.png` is included as capture-view evidence, not as sole authority.
 */
export function loadCaseEvidenceImages(
  caseDirPath: string,
  limit = 4,
): CaseEvidenceImage[] {
  const byVp = new Map<string, CaseEvidenceImage>();
  const push = (
    full: string,
    relPath: string,
    viewpoint: string,
    isCaptureView = false,
  ) => {
    if (!fs.existsSync(full) || fs.statSync(full).size < 2_000) return;
    const vp = normalizeViewpoint(viewpoint);
    if (byVp.has(vp) && !isCaptureView) return;
    const label = isCaptureView
      ? `[${vp}|captureView] ${relPath}`
      : `[${vp}] ${relPath}`;
    byVp.set(vp, {
      url: fileToLlmDataUrl(full),
      name: label,
      viewpoint: vp,
      relPath,
      isCaptureView,
    });
  };

  const { views } = readReferencesManifest(caseDirPath);
  for (const view of views) {
    const rel = String(view.path || view.file || "")
      .replace(/\\/g, "/")
      .replace(/^\.\//, "");
    if (!rel) continue;
    const full = path.join(caseDirPath, rel);
    const vp = normalizeViewpoint(
      String(view.viewpoint || view.role || "secondary"),
    );
    const isCap =
      rel === "reference.png" || String(view.role || "") === "primary";
    push(full, rel, isCap && vp === "secondary" ? "front" : vp, isCap);
  }

  const primary = path.join(caseDirPath, "reference.png");
  if (!byVp.has("front") && !byVp.has("iso")) {
    push(primary, "reference.png", "front", true);
  } else if (fs.existsSync(primary) && fs.statSync(primary).size >= 2_000) {
    // Ensure capture view is present even if labeled iso
    if (![...byVp.values()].some((x) => x.isCaptureView)) {
      const existing = byVp.get("front") || byVp.get("iso");
      if (!existing || existing.relPath !== "reference.png") {
        push(primary, "reference.png", "front", true);
      }
    }
  }

  const refsDir = path.join(caseDirPath, "references");
  if (fs.existsSync(refsDir)) {
    for (const f of fs.readdirSync(refsDir).sort()) {
      if (!/\.(png|jpe?g|webp)$/i.test(f)) continue;
      const vp = viewpointFromStem(path.parse(f).name) || "secondary";
      push(path.join(refsDir, f), `references/${f}`, vp, false);
    }
  }

  for (const name of ["ref-01.png", "ref-02.png", "ref-03.png", "rear.png"]) {
    const full = path.join(caseDirPath, name);
    const vp = viewpointFromStem(path.parse(name).name) || "secondary";
    push(full, name, vp, false);
  }

  const ordered: CaseEvidenceImage[] = [];
  for (const vp of ELEVATION_ORDER) {
    const hit = byVp.get(vp);
    if (hit) ordered.push(hit);
  }
  for (const [vp, im] of byVp) {
    if (!ELEVATION_ORDER.includes(vp as (typeof ELEVATION_ORDER)[number])) {
      ordered.push(im);
    }
  }

  // Dedupe by relPath while keeping order
  const seen = new Set<string>();
  const out: CaseEvidenceImage[] = [];
  for (const im of ordered) {
    if (seen.has(im.relPath)) continue;
    seen.add(im.relPath);
    out.push(im);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Load reference.png + elevation evidence as data URLs for vision.
 * Equal evidence chain — capture view is labeled, not sole authority.
 */
export function loadCaseReferenceImages(
  caseDirPath: string,
  limit = 4,
): CaseImageInput[] {
  return loadCaseEvidenceImages(caseDirPath, limit).map((im) => ({
    url: im.url,
    name: im.name,
  }));
}

/** Facade panel / asset naming hints that cover an elevation. */
export function elevationCoveredInFactory(
  content: string,
  elevation: EvidenceElevation,
  hungAssets: string[],
): { hasPanel: boolean; hasMap: boolean } {
  const c = String(content || "");
  const assets = hungAssets.map((a) => a.toLowerCase());
  let panelRe: RegExp;
  let mapRe: RegExp;
  if (elevation === "front") {
    panelRe = /facade-[a-z0-9_-]*front/i;
    mapRe = /(front|zheng)/i;
  } else if (elevation === "rear") {
    panelRe = /facade-[a-z0-9_-]*rear/i;
    mapRe = /(rear|back|hou)/i;
  } else if (elevation === "left") {
    panelRe = /facade-[a-z0-9_-]*(?:left|west)/i;
    mapRe = /(left|west|side[-_]?l)/i;
  } else {
    panelRe = /facade-[a-z0-9_-]*(?:right|east)/i;
    mapRe = /(right|east|side[-_]?r)/i;
  }
  const hasPanel = panelRe.test(c);
  const hasMap =
    assets.some((a) => mapRe.test(a)) ||
    // hung path next to elevation facade name in same factory
    (hasPanel &&
      new RegExp(
        `${panelRe.source}[\\s\\S]{0,120}(?:assets\\/|style\\.image)`,
        "i",
      ).test(c));
  return { hasPanel, hasMap };
}

export function missingEvidenceFacades(
  caseDirPath: string,
  factoryContent: string,
): EvidenceElevation[] {
  const elevs = listEvidenceElevations(caseDirPath);
  return elevs.filter((e) => {
    if (e === "front") {
      // Front usually covered by any facade-*-front; if no elev evidence beyond capture, skip
      return (
        elevs.length > 1 &&
        !elevationCoveredInFactory(factoryContent, e, []).hasPanel
      );
    }
    return !elevationCoveredInFactory(factoryContent, e, []).hasPanel;
  });
}

export function missingEvidenceMaps(
  caseDirPath: string,
  factoryContent: string,
  hungAssets: string[],
): EvidenceElevation[] {
  const elevs = listEvidenceElevations(caseDirPath);
  // Only enforce when user supplied multi-elevation evidence
  if (elevs.length < 2) return [];
  return elevs.filter((e) => {
    const { hasMap } = elevationCoveredInFactory(
      factoryContent,
      e,
      hungAssets,
    );
    return !hasMap;
  });
}

/**
 * Blender analogue of elevationCoveredInFactory: script/object names must
 * show openings or mass work for that evidence elevation (not facade-* plates).
 */
export function elevationCoveredInBlenderScene(
  scriptContent: string,
  objectNames: string[],
  elevation: EvidenceElevation,
): boolean {
  const joined = `${scriptContent}\n${objectNames.join("\n")}`;
  const elevTok =
    elevation === "front"
      ? /front|south|\+Z|portal|entrance|gate|zheng/i
      : elevation === "rear"
        ? /rear|back|north|\-Z|hou/i
        : elevation === "left"
          ? /left|west|\-X/i
          : /right|east|\+X/i;
  if (!elevTok.test(joined)) return false;
  // Mentioning the elevation is enough for coverage. Do NOT require openings on
  // every face — many side/rear walls are truly flat (有凹才凹，无凹不硬挖).
  return true;
}

/** Elevations with photos but no matching Blender openings/names (multi-view only). */
export function missingEvidenceBlenderElevations(
  caseDirPath: string,
  scriptContent: string,
  objectNames: string[],
): EvidenceElevation[] {
  const elevs = listEvidenceElevations(caseDirPath);
  if (elevs.length < 2) return [];
  return elevs.filter(
    (e) => !elevationCoveredInBlenderScene(scriptContent, objectNames, e),
  );
}

/**
 * Blender material: when multi-elevation evidence exists, assets/paint should
 * not be a single front-only map — require elevation tokens in paint or asset names.
 */
export function missingEvidenceBlenderMaps(
  caseDirPath: string,
  paintContent: string,
  assetNames: string[],
): EvidenceElevation[] {
  const elevs = listEvidenceElevations(caseDirPath);
  if (elevs.length < 2) return [];
  const bag = `${paintContent}\n${assetNames.join("\n")}`.toLowerCase();
  return elevs.filter((e) => {
    const tok =
      e === "front"
        ? /front|south|zheng|ivory|plaster|adobe|wall/
        : e === "rear"
          ? /rear|back|north|hou/
          : e === "left"
            ? /left|west/
            : /right|east/;
    return !tok.test(bag);
  });
}

const DERIVE_SYSTEM = `You are an architectural STRUCTURE analyst for img2thingjs (structural-pass only).
Given building reference photo(s) AND the frozen editor envelope boxes, output ONLY valid JSON (no markdown) for schema img2thingjs.structural-parts.v1.

HARD — multi-view evidence chain (平等证据，不是主图+辅图):
- Every labeled image ([front]/[rear]/[left]/[right]/[iso]|captureView) is equal geometric evidence.
- captureView is ONLY the locked camera frame for later blockout scoring — NOT the sole truth for side/rear massing.
- If a face has its own evidence photo, mass/cue for that elevation MUST follow that photo. Do not invent side/rear from the front-only capture.
- In notes, cite which viewpoint supports each mass/cue when multi-view is present.
- authority field: list evidence used, e.g. "evidence:front+rear+left+right" (not only reference.png).

HARD — bind to scene scale (尺寸必须相对场景体块):
- Editor boxes / AABB are the ONLY absolute meters. ThingJS Box(w,h,d) = X width, Y height, Z depth (Y-up).
- All size language MUST be ratios of envelope (e.g. podiumH≈0.22*mainH, recess≈0.18*mainD, pavilion matches left editor box).
- NEVER invent free-standing absolute sizes (20×19×10) that rewrite envelope W·H·D.
- Recess/overhang = inset inside the frozen AABB — do not scale the whole tower down.
- Echo the provided envelope into JSON field "envelope".

HARD — ignore materials (结构阶段不考虑材质):
- Ignore facade paint, cladding color, glass vs opaque tint, dark/light bands, window grids, louvers, albedo contrast.
- Do NOT split masses because left is dark grey and right is beige — that is material, not structure.
- notes / descriptions: geometry + ratios only. Never write color or material words.

Analyze ONLY structure — 凹 AND 凸 from the photos (never invent either; never convert one into the other):
1) Recess / setback / void — ONLY where photos show volume going back / open undercroft.
2) Proud volume — cantilever, outer frame, parapet, canopy — outer skin stays at EXT; inner/ground/curtain may set back to READ as 凸.
3) Secondary masses with a distinct clay silhouette — map to editor boxes when present.
4) Cues: soffit, columns/pilotis, canopy, deep recess void, proud-frame/perimeter-return, parapet.

HARD — deepen clay from photos; never recess-only when photos show proud leftover:
- Blockout = few solid silhouette boxes. Structural-pass is NOT renaming those boxes to mass-*.
- Undercroft void AND upper-wing cantilever are a pair; curtain inset AND corner frame standing proud are a pair. List both in recessHints + protrusionHints when BOTH appear.
- If photos show a proud wing / frame / canopy: implement 凸 (leftover outer mass at EXT). Do NOT replace that with a full-mass inset that reads as 凹.
- Forbidden: rename-only; inset-only when photos show cantilever/frame/parapet; inventing % recess to “pass a gate”; turning 凸 into 凹.

Rules:
- Parts list = geometric evidence on photos. Do not invent crown setbacks, side towers, or rear colonnades unless clearly visible as volume.
- Axis convention: front=+Z, rear=-Z, left=-X, right=+X.
- massList: tower/main, podium/base, atrium/pavilion, link/connector, undercroft ground; present:false for crown if flat continuous roof. A thin parapet may be a cue, not a crown mass.
- cueOwnership: real structural cues only.
- recessHints: advisory only (never a hard gate / never a % quota). ONLY when photos show real volume setback/void. Flat facade → minRatio:0, front:false, rear:false. Do NOT invent 12% recess.
- voidOrganization: ALWAYS fill. continuous_band | local_openings | storey_setback | courtyard | mixed | none. Flat facade → none. Describes HOW primary voids organize (not building type).
- protrusionHints: ALWAYS fill from photos. If cantilever/proud-frame/parapet/canopy visible: required:true, kinds:[...]. If none: required:false, kinds:[]. minRatio is advisory description only.
- dualAxis:true only if BOTH front and rear show recess/overhang on the photos.
- required:true for items the factory MUST build in structural-pass.
- Structural craft = Void first (true inset / void-defining col+soffit / proud leftover). Interior decks / glass-skin / dense mullions / facade panels belong to form — never list them as structural required masses.
- forbiddenInventions: include "absolute sizes that ignore editor envelope", "split masses by facade color/material", "mandatory recess when photos are flat", "rename-only structural", "recess-only structural when photos show proud frame/cantilever/parapet", "turning protrusion into inset recess", "ignoring rear/left/right evidence photos", "fake recess overlay boxes (mass-*-recess)", "interior fitout as structural".

JSON shape:
{
  "schema": "img2thingjs.structural-parts.v1",
  "case": "<case>",
  "authority": "evidence:front+rear+left",
  "envelope": { "source": "editor-scene", "boxes": [], "aabb": {} },
  "massList": [{"id":"mass-tower-shaft","kind":"shaft","present":true,"required":true,"note":"ratios of envelope only; from [front]+[left]"}],
  "cueOwnership": [{"cueId":"cue-soffit*","axis":"+Z","elevation":"front","required":true,"description":"geometry + ratio of envelope"}],
  "recessHints": {"minRatio":0,"dualAxis":false,"front":false,"rear":false},
  "voidOrganization": "local_openings",
  "protrusionHints": {"required":true,"kinds":["cantilever","proud-frame"],"minRatio":0,"front":true,"rear":false},
  "forbiddenInventions": ["absolute sizes that ignore editor envelope", "split masses by facade color/material", "mandatory recess when photos are flat", "recess-only when photos show proud volume", "turning protrusion into inset recess", "ignoring rear/left/right evidence photos", "fake recess overlay boxes", "interior fitout as structural"]
}`;

export async function deriveStructuralPartsWithLlm(params: {
  llm: LlmConfig;
  caseName: string;
  images: CaseImageInput[];
  massingAuthority?: string;
  envelope?: CaseEnvelopeSummary | null;
}): Promise<StructuralPartsV1> {
  if (!params.images.length) {
    throw new Error("无参考图可读：需要 reference.png 或 references/*");
  }
  const client = new OpenAI({
    apiKey: params.llm.apiKey,
    baseURL: params.llm.baseURL,
  });

  const env = params.envelope;
  const envelopeBlock = env
    ? [
        "FROZEN EDITOR ENVELOPE (absolute meters — structural sizes MUST be ratios of these):",
        JSON.stringify(env, null, 2),
        "ThingJS: Box(w,h,d) with Y-up. Map primary shaft to largest vertical box; pavilion/annex to side boxes when present.",
      ].join("\n")
    : "WARNING: no editor envelope found — still use relative ratios only; do not invent a new overall W·H·D.";

  const content: OpenAI.Chat.ChatCompletionContentPart[] = [
    {
      type: "text",
      text: [
        `Case: ${params.caseName}`,
        `massingAuthority: ${params.massingAuthority || "unknown"}`,
        envelopeBlock,
        "Return structural-parts JSON only.",
        "MULTI-VIEW EVIDENCE: every labeled image is equal. captureView locks camera only — side/rear masses MUST follow their own evidence photos when present.",
        "Ignore materials/colors; analyze structure from photos only. Recess AND protrusion as evidence (never invent % quotas; never turn proud volume into inset recess). Always fill protrusionHints.",
        "Image order / labels:",
        ...params.images.map((im, i) => `${i + 1}. ${im.name || "image"}`),
      ].join("\n"),
    },
    ...params.images.map(
      (im): OpenAI.Chat.ChatCompletionContentPart => ({
        type: "image_url",
        image_url: { url: im.url, detail: "high" },
      }),
    ),
  ];

  const resp = await client.chat.completions.create({
    model: params.llm.model,
    temperature: 0.2,
    messages: [
      { role: "system", content: DERIVE_SYSTEM },
      { role: "user", content },
    ],
  });

  const text = resp.choices[0]?.message?.content?.trim() || "";
  const jsonText = extractJsonObject(text);
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error(`LLM 返回非 JSON：${text.slice(0, 400)}`);
  }
  const checked = validateStructuralPartsShape(parsed);
  if (!checked.ok) {
    throw new Error(checked.error);
  }
  return {
    ...checked.parts,
    schema: STRUCTURAL_PARTS_SCHEMA,
    case: params.caseName,
    authority:
      checked.parts.authority ||
      (params.images.some((im) => /\[(front|rear|left|right)/i.test(im.name || ""))
        ? `evidence:${params.images
            .map((im) => (im.name || "").match(/\[([a-z|]+)/i)?.[1] || "")
            .filter(Boolean)
            .join("+") || "multi"}`
        : "evidence:reference"),
    massingAuthority: params.massingAuthority,
    envelope: env || checked.parts.envelope,
    derivedAt: new Date().toISOString(),
  };
}

function extractJsonObject(text: string): string {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) return fence[1].trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) return text.slice(start, end + 1);
  return text;
}

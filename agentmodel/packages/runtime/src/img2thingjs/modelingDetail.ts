import fs from "node:fs";
import path from "node:path";

/** Per-case generation detail budget (not mesh LOD). */
export type ModelingDetailLevel = "low" | "medium" | "high";

export const MODELING_DETAIL_REL = path.join(
  "reviews",
  "modeling-detail.json",
);

export type ModelingDetailPolicy = {
  level: ModelingDetailLevel;
  labelZh: string;
  /** Soft/hard target for paint canvas short side. */
  paintMinShortSide: number;
  /** Enforce paint canvas size in material gate. */
  enforcePaintSize: boolean;
  /** Side-elevation window U width below this → floating-stamp reject. */
  sparseSideMaxWindowU: number;
  /** Min effective Boolean cuts for structural (script must still have Boolean). */
  minBooleanCuts: number;
  /**
   * High: blockout pavilion/from_pydata roofs alone do NOT clear form —
   * need readable main facade + ≥2 style-agnostic craft classes.
   */
  formRequiresExtraCraft: boolean;
  /** High: material fails without site-* or explicit no-site. */
  requireSiteOrNoSite: boolean;
  /**
   * Min facade texture density score in paint for material (0 = off).
   * Field name kept for compatibility; scored by countPaintTextureMarks (not window-only).
   */
  minPaintWindowMarks: number;
  /** Prompt lines injected into continue / forced-advance. */
  continueLines: string[];
};

export function assertModelingDetailLevel(raw: string): ModelingDetailLevel {
  const k = String(raw || "")
    .trim()
    .toLowerCase();
  if (k === "low" || k === "low-detail" || k === "l" || k === "低") return "low";
  if (k === "high" || k === "high-detail" || k === "h" || k === "高")
    return "high";
  if (
    k === "medium" ||
    k === "mid" ||
    k === "m" ||
    k === "中" ||
    k === "default" ||
    k === ""
  ) {
    return "medium";
  }
  throw new Error("模型精细度须为 low / medium / high（低/中/高）");
}

export function modelingDetailPolicy(
  levelInput?: ModelingDetailLevel | string | null,
): ModelingDetailPolicy {
  let level: ModelingDetailLevel = "medium";
  try {
    level = assertModelingDetailLevel(String(levelInput ?? "medium"));
  } catch {
    level = "medium";
  }
  if (level === "low") {
    return {
      level,
      labelZh: "低",
      paintMinShortSide: 512,
      enforcePaintSize: false,
      sparseSideMaxWindowU: 0.14,
      minBooleanCuts: 1,
      formRequiresExtraCraft: false,
      requireSiteOrNoSite: false,
      minPaintWindowMarks: 0,
      continueLines: [
        "DETAIL=low（生成细节预算·低）：结构只挖参考上最醒目的入口/主窗带；禁止密网格 Boolean。",
        "造型可从简（可见厚度即可）；材质 paint 短边约≥512，窗格疏一些；场地 site-* 可不做除非用户点名。",
        "口令：低精细=少挖少画快过关，仍须像参考大轮廓。",
      ],
    };
  }
  if (level === "high") {
    return {
      level,
      labelZh: "高",
      paintMinShortSide: 2048,
      enforcePaintSize: true,
      sparseSideMaxWindowU: 0.22,
      minBooleanCuts: 4,
      formRequiresExtraCraft: true,
      requireSiteOrNoSite: true,
      minPaintWindowMarks: 48,
      continueLines: [
        "DETAIL=high（硬·观感必须明显细于 medium）：禁止「大盒子 + 平面贴图」交差——参考上醒目的构件须做成凸出/凹进的真几何。",
        "结构：主立面须可读；有证据的立面按图处理；禁止其它方向无故光墙。仍禁止四面密窗挖空壳。",
        "造型（建筑类型无关）：①环楼同构细部 ②≥3 类真几何（循环 detail / 立面节奏 / 檐口遮阳 / 栏杆柱廊 / 顶构件 / Solidify·Inset 等，按参考选）③须有凸出可读的次级构件（框料/竖肋/椽/遮阳/分缝条等循环，禁止只靠 paint 画格子）④参考上的主视觉点缀（招牌/雨棚/女儿墙/机房/檐下等）做成独立几何，勿只画进贴图。",
        "材质：paint 短边≥2048；立面纹理密；site-* 或 no-site: closeup。",
        "口令：高精细=走近能看出真几何层次，细部跟参考走，不跟固定构件清单走。",
      ],
    };
  }
  return {
    level: "medium",
    labelZh: "中",
    paintMinShortSide: 1024,
    enforcePaintSize: false,
    sparseSideMaxWindowU: 0.18,
    minBooleanCuts: 2,
    formRequiresExtraCraft: false,
    requireSiteOrNoSite: false,
      minPaintWindowMarks: 0,
      continueLines: [
      "DETAIL=medium（生成细节预算·中·默认）：结构有凹才凹；造型对照参考可见构件；材质分面自绘挂图。",
      "细部须咬合；重要檐口/栏杆尽量环楼或至少两三面同构，禁止只做对齐视口正面一排。",
      "paint 短边约≥1024；密窗格走贴图，禁止密网格 Boolean 空壳。",
    ],
  };
}

export function readModelingDetailFromDir(dir: string): ModelingDetailLevel {
  const full = path.join(dir, MODELING_DETAIL_REL);
  if (fs.existsSync(full)) {
    try {
      const raw = JSON.parse(fs.readFileSync(full, "utf8")) as {
        level?: string;
        detail?: string;
      };
      return assertModelingDetailLevel(
        String(raw.level || raw.detail || "medium"),
      );
    } catch {
      /* fall through */
    }
  }
  // Fallback: embedded in modeling-backend.json (survives if detail file was wiped).
  const backendFull = path.join(dir, "reviews", "modeling-backend.json");
  if (fs.existsSync(backendFull)) {
    try {
      const raw = JSON.parse(fs.readFileSync(backendFull, "utf8")) as {
        detail?: string;
        modelingDetail?: string;
        level?: string;
      };
      if (raw.detail || raw.modelingDetail || raw.level) {
        return assertModelingDetailLevel(
          String(raw.detail || raw.modelingDetail || raw.level),
        );
      }
    } catch {
      /* ignore */
    }
  }
  return "medium";
}

export function writeModelingDetailToDir(
  dir: string,
  levelInput: ModelingDetailLevel | string,
): ModelingDetailLevel {
  const level = assertModelingDetailLevel(String(levelInput));
  fs.mkdirSync(path.join(dir, "reviews"), { recursive: true });
  const doc = {
    schema: "img2thingjs.modeling-detail.v1",
    level,
    labelZh: modelingDetailPolicy(level).labelZh,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(
    path.join(dir, MODELING_DETAIL_REL),
    `${JSON.stringify(doc, null, 2)}\n`,
    "utf8",
  );
  // Mirror into modeling-backend.json so DETAIL isn't lost if one file is deleted.
  const backendFull = path.join(dir, "reviews", "modeling-backend.json");
  try {
    let backendDoc: Record<string, unknown> = {
      schema: "img2thingjs.modeling-backend.v1",
      backend: "thingjs",
    };
    if (fs.existsSync(backendFull)) {
      backendDoc = JSON.parse(fs.readFileSync(backendFull, "utf8")) as Record<
        string,
        unknown
      >;
    }
    backendDoc.detail = level;
    backendDoc.modelingDetail = level;
    backendDoc.updatedAt = new Date().toISOString();
    fs.writeFileSync(
      backendFull,
      `${JSON.stringify(backendDoc, null, 2)}\n`,
      "utf8",
    );
  } catch {
    /* non-fatal */
  }
  return level;
}

export function modelingDetailContinueBlock(dir: string): string {
  const policy = modelingDetailPolicy(readModelingDetailFromDir(dir));
  return [`【模型精细度·${policy.labelZh}】`, ...policy.continueLines].join(
    "\n",
  );
}

export type HighDetailFormAssessment = {
  ok: boolean;
  reason: string;
  /** Main facade readable via openings, wall rhythm, or diverse non-gallery cuts. */
  wallReadable: boolean;
  /** Details wrap more than the capture-view front only. */
  wrapAround: boolean;
  /** Architecture-agnostic craft class ids that scored. */
  craftClasses: string[];
  /** @deprecated alias of wallReadable for older callers */
  walls: boolean;
  eaves: boolean;
  rails: boolean;
  roofLift: boolean;
};

function hasDenseLoop(script: string, tokenRe: RegExp): boolean {
  const re = new RegExp(
    String.raw`for\s+[^\n]{0,80}(?:range|in)[\s\S]{0,260}?(?:${tokenRe.source})`,
    "i",
  );
  return re.test(script);
}

/** Loop that batch-creates secondary geometry — naming-agnostic. */
function hasDenseRepeatCraft(script: string): boolean {
  if (
    /for\s+[^\n]{0,80}range\s*\(\s*(?:[6-9]|\d{2,})\s*\)[\s\S]{0,420}?(?:['\"]detail-|['\"]cue-|name\s*=\s*f?['\"][^'\"]*(?:detail|fin|rail|louver|mullion|transom|column|panel|shade|rib|perimeter))/i.test(
      script,
    )
  ) {
    return true;
  }
  if (
    /for\s+[^\n]{0,100}(?:mullion|transom|perimeter|竖肋)/i.test(script) ||
    /mullion|transom/i.test(script) &&
      /for\s+[^\n]{0,60}range\s*\(\s*(?:[6-9]|\d{2,})/i.test(script)
  ) {
    return true;
  }
  return /for\s+[^\n]{0,80}range\s*\(\s*(?:[8-9]|\d{2,})\s*\)[\s\S]{0,360}?(?:primitive_cube_add|primitive_cylinder_add|ops\.mesh\.primitive)/i.test(
    script,
  );
}

function nonGalleryCutNames(script: string): string[] {
  const names = [
    ...script.matchAll(/['\"]cut-([^'\"]+)['\"]/gi),
  ].map((m) => String(m[1] || "").toLowerCase());
  return [
    ...new Set(
      names.filter(
        (n) => n && !/gallery|廊道|廊|soffit|eave-void|pilotis-void/i.test(n),
      ),
    ),
  ];
}

/** True if form details are generated around the mass — not capture-view front only. */
export function hasAroundBuildingCraft(scriptContent: string): boolean {
  const s = scriptContent || "";
  if (
    /for\s+[^\n]{0,100}in\s*(?:sides|SIDES|FACES|EDGES|quads|四向|方位)/i.test(
      s,
    ) &&
    /detail-|rail|rafter|colonnade|eave|balcony|fin-|mullion|遮阳|perimeter|reveal/i.test(
      s,
    )
  ) {
    return true;
  }
  if (
    /for\s+\([^)]*(?:sx|sy|ox|oy|dx|dy|side)[^)]*\)\s+in\s*/i.test(s) &&
    /(?:-1\s*,\s*0|0\s*,\s*-1|1\s*,\s*0|0\s*,\s*1)/.test(s) &&
    /detail-|rail|rafter|colonnade|eave|balcony|fin-|mullion|perimeter|reveal/i.test(
      s,
    )
  ) {
    return true;
  }
  if (
    /for\s+[^\n]{0,80}in\s*\[[^\]]{0,200}(?:front|back|rear|left|right)/i.test(
      s,
    ) &&
    /detail-|rail|rafter|colonnade|eave|balcony|mullion|perimeter|reveal/i.test(
      s,
    )
  ) {
    return true;
  }
  // Modern curtain: named perimeter / reveals / mullions on ≥3 elevations.
  const sideHits = new Set<string>();
  const bump = (k: string) => {
    const x = k.toLowerCase();
    if (x === "f" || x === "front" || x === "south") sideHits.add("front");
    else if (x === "b" || x === "back" || x === "rear" || x === "north")
      sideHits.add("back");
    else if (x === "l" || x === "left" || x === "west") sideHits.add("left");
    else if (x === "r" || x === "right" || x === "east") sideHits.add("right");
    else sideHits.add(x);
  };
  for (const m of s.matchAll(
    /(?:detail|facade|perimeter|struct|cut|mullion|transom|reveal)[a-z0-9_-]*(front|back|rear|left|right)/gi,
  )) {
    bump(String(m[1] || ""));
  }
  for (const m of s.matchAll(
    /['\"][^'\"]*-(front|back|rear|left|right)[^'\"]*['\"]/gi,
  )) {
    bump(String(m[1] || ""));
  }
  // for side, x in (('left',…),('right',…)) style modern pier loops
  if (
    /for\s+[^\n]{0,40}in\s*\(\s*\(\s*['\"]left['\"]/i.test(s) &&
    /['\"]right['\"]/i.test(s) &&
    (/['\"]rear['\"]|rear-/i.test(s) || /front-/i.test(s))
  ) {
    return true;
  }
  return sideHits.size >= 3;
}

/**
 * High form: main facade readable + ≥2 craft classes + wrap-around (not front-only).
 * Prefers structural signals (dense loops / Solidify·Inset) over style keywords.
 */
export function assessHighDetailFormCraft(
  scriptContent: string,
): HighDetailFormAssessment {
  const s = scriptContent || "";

  const openingHits =
    (s.match(
      /['\"]cut-[^'\"]*(?:window|door|bay|portal|entrance|格扇|窗|门洞)[^'\"]*['\"]/gi,
    ) || []
    ).length +
    (s.match(
      /recess\([^)]*['\"][^'\"]*(?:window|door|bay|portal|entrance|格扇|窗|门)[^'\"]*['\"]/gi,
    ) || []
    ).length;

  const facadeRhythmHits = (
    s.match(
      /mullion|竖肋|louver|brise|遮阳|fin-|detail-fin|curtain-wall|panel-reveal|facade-fin|sunshade|reveal-/gi,
    ) || []
  ).length;
  const facadeRhythm =
    hasDenseLoop(
      s,
      /mullion|竖肋|louver|brise|遮阳|fin-|detail-fin|curtain|sunshade|panel-reveal|reveal-/,
    ) || facadeRhythmHits >= 6;

  const hasSolidify = /solidify|SOLIDIFY|Solidify/i.test(s);
  const hasInset = /bpy\.ops\.mesh\.inset|inset_faces/i.test(s);
  const shellOps = hasSolidify && hasInset;
  const denseRepeat = hasDenseRepeatCraft(s);
  const nonGalleryCuts = nonGalleryCutNames(s);
  const wrapAround = hasAroundBuildingCraft(s);

  const wallReadable =
    openingHits >= 2 ||
    facadeRhythm ||
    nonGalleryCuts.length >= 3 ||
    (shellOps && (openingHits >= 1 || facadeRhythm || denseRepeat)) ||
    (denseRepeat && nonGalleryCuts.length >= 2) ||
    /fitout-(?:deck|slab|back|glass-skin)|FITOUT_GLASS_SKIN_INSET\s*=/i.test(s);

  const eavesOrShade =
    hasDenseLoop(
      s,
      /eave-rafter|detail-eave-rafter|\brafter\b|椽|purlin|awning|canopy|cornice|檐口|遮阳板/,
    ) ||
    (
      s.match(
        /eave-rafter|detail-eave-rafter|\brafter\b|椽|purlin|awning|canopy|cornice|檐口/gi,
      ) || []
    ).length >= 10;

  const railsOrColonnade =
    hasDenseLoop(
      s,
      /baluster|栏杆|detail-rail|detail-balcony|detail-railing|colonnade|pilaster|廊柱|pilotis/,
    ) ||
    (
      s.match(
        /baluster|栏杆|detail-railing|detail-balcony|colonnade|pilaster|廊柱/gi,
      ) || []
    ).length >= 8;

  const topArticulation =
    /upturned|飞檐|起翘|eave-curve|curved-eave|roof-upturn|dougong|斗拱|parapet|女儿墙|penthouse|mechanical|机房|roof-ridge|天际线|crown|屋顶构架/i.test(
      s,
    ) || hasSolidify;

  // Fitout craft (glass-skin / deck / reveal) counts toward high-detail form —
  // avoid forcing dense window-frame spam when recess Fitout is the reference cue.
  const fitoutCraft =
    /fitout-(?:deck|slab|back|fill|rail|glass-skin|interior)|FITOUT_CLASS\s*=|FITOUT_APERTURE_SEAL\s*=|FITOUT_GLASS_SKIN_INSET\s*=/i.test(
      s,
    );

  const craftClasses: string[] = [];
  if (openingHits >= 2 || facadeRhythm || nonGalleryCuts.length >= 3) {
    craftClasses.push("facade");
  }
  if (denseRepeat) craftClasses.push("dense_repeat");
  if (eavesOrShade) craftClasses.push("eaves_or_shade");
  if (railsOrColonnade) craftClasses.push("rail_or_colonnade");
  if (topArticulation) craftClasses.push("top");
  if (shellOps) craftClasses.push("shell");
  if (wrapAround) craftClasses.push("wrap_around");
  if (fitoutCraft) craftClasses.push("fitout");

  // facadeRhythm counts as a craft class for modern curtain walls (with wrap).
  const secondaryCount = [
    denseRepeat,
    eavesOrShade,
    railsOrColonnade,
    topArticulation,
    shellOps,
    facadeRhythm,
    fitoutCraft,
  ].filter(Boolean).length;

  // Protruding secondary craft — style-agnostic (frames OR fins OR rafters OR shell…).
  const protrudingLoop =
    /for\s+[^\n]{0,100}range\s*\(\s*(?:[6-9]|\d{2,})\s*\)[\s\S]{0,280}?(?:mullion|transom|竖挺|腰线|fin-|louver|rafter|椽|baluster|栏杆|detail-|panel-reveal|遮阳|竖肋)/i.test(
      s,
    );
  const protrudingCraft =
    protrudingLoop ||
    shellOps ||
    (denseRepeat && (facadeRhythm || eavesOrShade || railsOrColonnade));

  // Focal accent beyond bare mass-* boxes — pick what the reference needs, no fixed type.
  const focalAccent =
    /billboard|signage|招牌|banner|logo-panel|canopy|awning|雨棚|dougong|斗拱|飞檐|parapet|女儿墙|penthouse|mechanical|机房|antenna|collar|portal|入口雨棚|crown-sign|finial/i.test(
      s,
    ) ||
    shellOps ||
    (eavesOrShade && railsOrColonnade);

  if (protrudingCraft) craftClasses.push("protruding_craft");
  if (focalAccent) craftClasses.push("focal_accent");

  const ok =
    wallReadable &&
    secondaryCount >= 3 &&
    wrapAround &&
    protrudingCraft &&
    focalAccent;
  const walls = wallReadable;
  const eaves = eavesOrShade || denseRepeat;
  const rails = railsOrColonnade;
  const roofLift = topArticulation;

  if (ok) {
    return {
      ok: true,
      reason: "",
      wallReadable,
      wrapAround,
      craftClasses,
      walls,
      eaves,
      rails,
      roofLift,
    };
  }

  const missing: string[] = [];
  if (!wallReadable) {
    missing.push(
      "主立面须可读：开口、立面节奏、或多种非廊道凹进（禁止只廊道凹进的光墙）",
    );
  }
  if (secondaryCount < 3) {
    missing.push(
      "另须≥3 类真几何细部（循环 detail、檐口/遮阳、栏杆/柱廊、顶构件、Solidify、立面节奏等，按参考选）",
    );
  }
  if (!wrapAround) {
    missing.push(
      "细部须环楼：用 sides/±X±Y 循环生成，禁止只做对齐视口正面一排",
    );
  }
  if (!protrudingCraft) {
    missing.push(
      "须有凸出可读的次级构件循环（框料/竖肋/椽/遮阳/栏杆等或 Solidify·Inset），禁止只靠贴图画细节",
    );
  }
  if (!focalAccent) {
    missing.push(
      "参考上的主视觉点缀须独立几何（招牌/雨棚/女儿墙/机房/檐下等，按参考有则做），禁止只画进贴图",
    );
  }
  return {
    ok: false,
    reason: `精细度·高造型不足：${missing.join("；")}。禁止大盒子+平面贴图交差。`,
    wallReadable,
    wrapAround,
    craftClasses,
    walls,
    eaves,
    rails,
    roofLift,
  };
}

export function hasHighDetailFormCraft(scriptContent: string): boolean {
  return assessHighDetailFormCraft(scriptContent).ok;
}

/** Parse paint canvas short side from paint_facade_free.py. */
export function paintCanvasShortSide(paintContent: string): number | null {
  const paint = paintContent || "";
  const wh = paint.match(
    /\bW\s*,\s*H\s*=\s*(\d+)\s*,\s*(\d+)/i,
  ) || paint.match(/\bH\s*,\s*W\s*=\s*(\d+)\s*,\s*(\d+)/i);
  if (wh) {
    const a = Number(wh[1]);
    const b = Number(wh[2]);
    if (Number.isFinite(a) && Number.isFinite(b)) return Math.min(a, b);
  }
  const img = paint.match(
    /Image\.new\s*\(\s*['\"]RGB['\"]\s*,\s*\(\s*(\d+)\s*,\s*(\d+)\s*\)/i,
  );
  if (img) {
    const a = Number(img[1]);
    const b = Number(img[2]);
    if (Number.isFinite(a) && Number.isFinite(b)) return Math.min(a, b);
  }
  return null;
}

/** Count window-like drawing ops in paint script (legacy component). */
export function countPaintWindowMarks(paintContent: string): number {
  const paint = paintContent || "";
  const windowCalls = (paint.match(/\bwindow\s*\(/gi) || []).length;
  const darkRects = (
    paint.match(
      /rect\s*\([^)]*,\s*\(\s*(?:[1-9]|[1-9]\d|1\d{2}|2[0-4]\d)\s*,/gi,
    ) || []
  ).length;
  const rowLoop = /for\s+row\s+in\s+range\s*\(\s*(\d+)/i.exec(paint);
  const rows = rowLoop ? Number(rowLoop[1]) : 0;
  const colLoop = /for\s+(?:col|x|i|n)\s+in\s+(?:range\s*\(\s*(\d+)|\[)/i.exec(
    paint,
  );
  const cols = colLoop && colLoop[1] ? Number(colLoop[1]) : 0;
  const hasWinInRow = /for\s+row[\s\S]{0,500}?(?:window\s*\(|rect\s*\()/i.test(
    paint,
  );
  const implied =
    rows > 0 && hasWinInRow ? rows * Math.max(1, cols || 3) : 0;
  const nested =
    /for[\s\S]{0,80}for[\s\S]{0,120}rect\s*\(/i.test(paint) && rows >= 8
      ? rows * Math.max(4, cols || 4)
      : 0;
  return Math.max(
    windowCalls + Math.floor(darkRects / 3),
    implied,
    nested,
    windowCalls,
  );
}

/**
 * Facade texture density — windows help, but seams/bands/loops/multi-face also count.
 * Used by high-detail material gate instead of window-only scoring.
 */
export function countPaintTextureMarks(paintContent: string): number {
  const paint = paintContent || "";
  if (!paint.trim()) return 0;

  const windowScore = countPaintWindowMarks(paint);
  const rects = (paint.match(/\brect\s*\(/gi) || []).length;
  const drawOps = (
    paint.match(
      /\b(?:line|hline|vline|line_to|polygon|ellipse|arc|chord|grid|seam|joint|band|stripe|panel|groove|mortar|brick)\s*\(/gi,
    ) || []
  ).length;
  const faceBranches = (
    paint.match(
      /face\s*==\s*['\"](?:front|back|left|right|side|top|east|west|north|south)/gi,
    ) || []
  ).length;

  const rangeNs = [
    ...paint.matchAll(/for\s+\w+\s+in\s+range\s*\(\s*(\d+)/gi),
  ].map((m) => Number(m[1]));
  const bigRanges = rangeNs.filter((n) => Number.isFinite(n) && n >= 6);
  const loopProduct =
    bigRanges.length >= 2
      ? bigRanges[0]! * bigRanges[1]!
      : bigRanges.length === 1
        ? bigRanges[0]! * (rects >= 1 || drawOps >= 1 ? 4 : 1)
        : 0;

  const nestedDraw =
    /for[\s\S]{0,100}for[\s\S]{0,160}(?:rect|line|window|band|seam|panel)\s*\(/i.test(
      paint,
    )
      ? Math.max(24, loopProduct)
      : 0;

  const rgbTuples = (
    paint.match(
      /\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)/g,
    ) || []
  ).length;
  const colorVariety = Math.min(24, Math.max(0, rgbTuples - 2) * 2);

  return Math.max(
    windowScore,
    Math.floor(rects / 2) + drawOps * 2 + faceBranches * 6 + colorVariety,
    nestedDraw,
    loopProduct > 0 ? Math.floor(loopProduct / 2) : 0,
  );
}

export function detectWeakDetailPaint(params: {
  paintContent: string;
  policy: ModelingDetailPolicy;
}): { weak: boolean; reason: string } {
  const paint = params.paintContent || "";
  if (!paint.trim()) {
    return params.policy.enforcePaintSize || params.policy.minPaintWindowMarks > 0
      ? {
          weak: true,
          reason: `精细度·${params.policy.labelZh}：缺少 paint_facade_free.py。`,
        }
      : { weak: false, reason: "" };
  }
  if (params.policy.enforcePaintSize) {
    const short = paintCanvasShortSide(paint);
    if (short != null && short < params.policy.paintMinShortSide) {
      return {
        weak: true,
        reason: `精细度·高：paint 画布短边=${short}，须≥${params.policy.paintMinShortSide}（例如 W,H=2048,3072）。中档约 1024；高档必须更大更密。`,
      };
    }
  }
  if (params.policy.minPaintWindowMarks > 0) {
    const marks = countPaintTextureMarks(paint);
    if (marks < params.policy.minPaintWindowMarks) {
      return {
        weak: true,
        reason: `精细度·${params.policy.labelZh}：立面纹理过疏（密度约 ${marks}，须≥${params.policy.minPaintWindowMarks}）。用循环分缝/色带/窗格等加密度，禁止整面单色糊弄（不强制 window()）。`,
      };
    }
  }
  return { weak: false, reason: "" };
}

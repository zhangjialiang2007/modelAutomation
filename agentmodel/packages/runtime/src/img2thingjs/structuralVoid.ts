/**
 * Generic structural void craft — operation primitives by void organization.
 * Architecture-agnostic: continuous band → displace; local hole → Boolean;
 * storey setback → mass split / inset; courtyard → one through void.
 */
import fs from "node:fs";
import path from "node:path";

/** Script claims a Boolean DIFFERENCE void. */
export function scriptHasStructuralBoolean(script: string): boolean {
  return /boolean_difference\s*\(|operation\s*=\s*['"]DIFFERENCE['"]|modifiers\.new\([^)]*BOOLEAN/i.test(
    script,
  );
}

/**
 * Fold-point / path-aware control verts (preferred).
 * Knots at organization breakpoints — not uniform mid-span cuts.
 */
export function scriptHasFoldPointControls(script: string): boolean {
  return /place_band_knots|insert_control_loops|fold_knots|VOID_BAND_KNOTS|BAND_KNOTS\s*=/i.test(
    script,
  );
}

/**
 * Uniform densify (legacy) — often adds unnecessary mid-span verts.
 */
export function scriptHasUniformEdgeDensify(script: string): boolean {
  return /densify_edges|add_edge_loops|subdivide_edges|bmesh\.ops\.subdivide|bpy\.ops\.mesh\.(loopcut|loop_cut|subdivide)|loopcut_slide/i.test(
    script,
  );
}

/** Any edge-control evidence (fold knots preferred; uniform densify legacy). */
export function scriptHasEdgeControlDensity(script: string): boolean {
  return (
    scriptHasFoldPointControls(script) || scriptHasUniformEdgeDensify(script)
  );
}

/**
 * Script uses mesh displace craft (loop cut / inset / extrude / bmesh push)
 * rather than only volumetric Boolean carve.
 */
export function scriptHasStructuralDisplaceCraft(script: string): boolean {
  return /bpy\.ops\.mesh\.(loopcut|loop_cut|inset|extrude|knife|bisect|subdivide)|bmesh\.ops\.(inset|extrude|connect|bevel|subdivide)|inset_faces|push_band|place_band_knots|insert_control_loops|densify_edges|add_edge_loops|edge_slide|transform\.edge_slide|from_pydata[\s\S]{0,200}mass-/i.test(
    script,
  );
}

/**
 * Uniform densify without fold knots — many useless verts, missing breakpoints.
 */
export function detectUniformDensifyWithoutFoldKnots(script: string): {
  bad: boolean;
  reason: string;
} {
  const wantsBand =
    /VOID_ORGANIZATION\s*=\s*['"]continuous_band['"]/i.test(script) ||
    (/VOID_PRIMITIVE\s*=\s*['"]displace['"]/i.test(script) &&
      /push_band|连续|绕角|折带/i.test(script));
  if (!wantsBand) return { bad: false, reason: "" };
  if (scriptHasFoldPointControls(script)) return { bad: false, reason: "" };
  if (!scriptHasUniformEdgeDensify(script)) return { bad: false, reason: "" };
  // High uniform cuts without knots = classic failure mode.
  const highCuts =
    /densify_edges\([^)]*cuts\s*=\s*[3-9]|add_edge_loops\([^)]*cuts\s*=\s*[3-9]|densify_edges\([^)]*cuts\s*=\s*[1-9]\d/i.test(
      script,
    ) ||
    (/densify_edges|add_edge_loops/i.test(script) &&
      !/place_band_knots|insert_control_loops|VOID_BAND_KNOTS/i.test(script));
  if (!highCuts) return { bad: false, reason: "" };
  return {
    bad: true,
    reason:
      "连续带位移用了均匀 densify/add_edge_loops，却未在折带关键折点插点（place_band_knots / insert_control_loops / VOID_BAND_KNOTS）。" +
      "直线段上的密点大多无用，立面拐点/转角换向才需要控制点。须对照参考归纳少量 knots（0..1），只在折点插环再推拉；禁止均匀密切冒充折面。",
  };
}

/**
 * Displace without fold-aware controls = corner box or noisy uniform densify.
 * Generic: continuous-band must place verts at fold breakpoints, then pull.
 */
export function detectDisplaceMissingEdgeControls(script: string): {
  missing: boolean;
  reason: string;
} {
  const wantsDisplace =
    /VOID_PRIMITIVE\s*=\s*['"]displace['"]/i.test(script) ||
    /VOID_ORGANIZATION\s*=\s*['"]continuous_band['"]/i.test(script);
  if (!wantsDisplace) return { missing: false, reason: "" };
  const hasPull =
    /push_band|inset_faces|edge_slide|bmesh\.ops\.(inset|translate)|transform\.resize/i.test(
      script,
    ) || scriptHasStructuralDisplaceCraft(script);
  if (!hasPull && !scriptHasStructuralBoolean(script)) {
    return { missing: false, reason: "" };
  }
  const uniformBad = detectUniformDensifyWithoutFoldKnots(script);
  if (uniformBad.bad) {
    return { missing: true, reason: uniformBad.reason };
  }
  if (scriptHasFoldPointControls(script)) {
    return { missing: false, reason: "" };
  }
  // continuous_band requires fold knots (not uniform densify alone).
  if (/VOID_ORGANIZATION\s*=\s*['"]continuous_band['"]/i.test(script)) {
    return {
      missing: true,
      reason:
        "continuous_band 须 place_band_knots / insert_control_loops：对照参考把折带拐点写成 knots（归一化高度/位置），只在关键折点插控制环，再 push_band。" +
        "禁止只动八角点；禁止均匀 densify 堆无关中点。",
    };
  }
  if (scriptHasEdgeControlDensity(script)) {
    return { missing: false, reason: "" };
  }
  return {
    missing: true,
    reason:
      "位移塑形缺少控制顶点：须在主空折点插点（place_band_knots / insert_control_loops），再推拉。" +
      "禁止只动角点；均匀 densify 不能代替折点；超时用 bmesh knots，禁止砍环改回粗盒。",
  };
}

/** Any accepted structural void craft (Boolean OR displace). */
export function scriptHasStructuralVoidCraft(script: string): boolean {
  return (
    scriptHasStructuralBoolean(script) ||
    scriptHasStructuralDisplaceCraft(script)
  );
}

/** Count DIFFERENCE / boolean_difference call sites (stacking risk). */
export function countBooleanDifferenceSites(script: string): number {
  const a = script.match(/boolean_difference\s*\(/gi) || [];
  const b = script.match(/operation\s*=\s*['"]DIFFERENCE['"]/gi) || [];
  const c = script.match(/modifiers\.new\([^)]*BOOLEAN/gi) || [];
  return Math.max(a.length, b.length, c.length);
}

/** Effective cuts recorded by case scripts (removed_volume > 0). */
export function countEffectiveBooleanMeasurements(caseDirPath: string): number {
  let n = 0;
  const full = path.join(caseDirPath, "reviews", "boolean-measurements.json");
  if (fs.existsSync(full)) {
    try {
      const raw = JSON.parse(fs.readFileSync(full, "utf8")) as {
        measurements?: Array<{ removed_volume?: number }>;
      };
      const list = Array.isArray(raw.measurements) ? raw.measurements : [];
      n = Math.max(
        n,
        list.filter((m) => Number(m?.removed_volume) > 0.01).length,
      );
    } catch {
      /* ignore */
    }
  }
  // Runtime audit from build_scene: real DIFFERENCE volume removals.
  const effects = path.join(
    caseDirPath,
    "reviews",
    "structural-cut-effects.json",
  );
  if (fs.existsSync(effects)) {
    try {
      const raw = JSON.parse(fs.readFileSync(effects, "utf8")) as
        | Array<{ removed_volume?: number; changes_volume?: boolean }>
        | { cuts?: Array<{ removed_volume?: number; changes_volume?: boolean }> };
      const list = Array.isArray(raw)
        ? raw
        : Array.isArray(raw?.cuts)
          ? raw.cuts
          : [];
      n = Math.max(
        n,
        list.filter(
          (m) =>
            m?.changes_volume === true || Number(m?.removed_volume) > 0.01,
        ).length,
      );
    } catch {
      /* ignore */
    }
  }
  return n;
}

/**
 * Live .blend modifiers under-count after modifier_apply bake / to_mesh export.
 * Prefer max(probe, measurements/cut-effects, script-when-baked-or-measured).
 */
export function reconcileBooleanCutCount(params: {
  caseDir: string;
  probeCount: number;
  script: string;
}): { count: number; sources: string[] } {
  const probe = Math.max(0, Number(params.probeCount) || 0);
  const scriptN = countBooleanDifferenceSites(params.script || "");
  const measN = countEffectiveBooleanMeasurements(params.caseDir);
  const baked =
    /modifier_apply\s*\(|apply_all_booleans\s*\(|void_cut\s*\(/i.test(
      params.script || "",
    );
  const sources = [`probe:${probe}`];
  let count = probe;
  if (measN > count) {
    count = measN;
    sources.push(`measurements:${measN}`);
  }
  // Probe often under-counts after evaluated export; trust script when
  // runtime cut-effects already prove real removals, or modifiers were baked.
  if (scriptN > count && (baked || measN > 0)) {
    count = scriptN;
    sources.push(`script-baked:${scriptN}`);
  }
  return { count, sources };
}

/**
 * Generic integrity risk: many stacked Booleans on one mass without displace
 * craft — typical path to thin-core / fragmented main volume.
 */
export function detectBooleanStackRisk(script: string): {
  risk: boolean;
  reason: string;
  count: number;
} {
  const count = countBooleanDifferenceSites(script);
  // Loop that repeatedly Boolean-carves the same mass (generic stack risk).
  const loopStack =
    /for\s+\w+\s+in\s+range\s*\(\s*[4-9]\d*\s*\)[\s\S]{0,400}(boolean_difference|operation\s*=\s*['"]DIFFERENCE['"]|modifiers\.new\([^)]*BOOLEAN)/i.test(
      script,
    ) ||
    /for\s+\w+\s+in\s+range\s*\(\s*[4-9]\d*\s*\)[\s\S]{0,400}(boolean_difference|DIFFERENCE|BOOLEAN)/i.test(
      script,
    );
  const effective = loopStack ? Math.max(count, 5) : count;
  if (effective >= 5 && !scriptHasStructuralDisplaceCraft(script)) {
    return {
      risk: true,
      count: effective,
      reason:
        `主空布尔叠刀过多（约 ${effective} 处）且无插边/推面位移：易切成细核或碎段。` +
        `应按主空组织方式改用对应原语，或从干净主量整段重捏主空，禁止再叠切。`,
    };
  }
  return { risk: false, count: effective, reason: "" };
}

/**
 * Fitout-inside-void language — structural must NOT ask for or add these.
 * Generic: lining, slabs, rails, decks, glass infill, thickness cosmetics.
 */
export const STRUCTURAL_FITOUT_FIX_RE =
  /窗框|栏杆|密肋|招牌|贴图|material|form-refinement|Solidify装饰|再加.*(Boolean|布尔|一刀)|再切一刀|补假体积|斜盒子冒充|后退墙|内侧.*(墙|厚|补)|口内|洞内|廊内|凹廊内|楼板|deck|rail|soffit|slab|liner|fitout|玻璃栏|补厚度|加厚|铺板|踏步板|斜向板|衔接板|内侧补/i;

/** Object / add_box names that are Fitout, not primary void. */
export const STRUCTURAL_FITOUT_OBJECT_RE =
  /(?:cue-|detail-|fitout-)?(?:deck|rail|soffit|slab|liner|back-?wall|floor-?slab|glass-rail|balcony-slab|recess-slab)|后退墙|斜向楼板|凹廊楼板|口内/i;

/**
 * Detect premature Fitout while still in structural void craft.
 * Architecture-agnostic: counting lining/slab/rail boxes ≠ fixing void organization.
 */
export function detectPrematureStructuralFitout(script: string): {
  premature: boolean;
  reason: string;
  hits: number;
} {
  const nameHits =
    script.match(
      /(?:add_box|primitive_cube_add|name\s*=\s*['"])[^"'\)\n]{0,80}/gi,
    ) || [];
  let hits = 0;
  for (const line of nameHits) {
    if (STRUCTURAL_FITOUT_OBJECT_RE.test(line)) hits += 1;
  }
  // Also count explicit fitout helper comments / assignments.
  hits += (script.match(/FITOUT|fitout-|cue-deck|cue-rail|cue-soffit/gi) || [])
    .length;
  if (hits >= 3) {
    return {
      premature: true,
      hits,
      reason:
        `结构档出现约 ${hits} 处口内填充（楼板/后退墙/栏杆/deck/soffit 等）。` +
        `主空轮廓未定时禁止往口里填细节；先按原语修好主凹/开口组织与连通，口内填充留给造型档。`,
    };
  }
  return { premature: false, hits, reason: "" };
}

/** Injected knife / skill copy — universal op selection + Void before Fitout. */
export const STRUCTURAL_VOID_OP_RULE = [
  "【结构主空原语·硬·通用】先从参考归纳主结构空如何组织，再选原语（不套楼型清单）：",
  "连续凹带/绕角贯通带 → 先对照参考列出折点 knots，place_band_knots/insert_control_loops 只在拐点插环，再推面；",
  "局部洞/门洞 → Boolean 或真 inset；",
  "整层退台/体块错位 → 分层 mass 或一次整体缩进；",
  "中庭/内院 → 一次贯通挖空，禁止多刀斜切凑空隙。",
  "主量须保持一块连通体；禁止叠布尔切成细核/多段。碎稿则从干净主量按原语重捏主空。",
  "【控制顶点·硬】点在关键折点上，不在直线段上均匀密切；禁止只动八角点；禁止 densify 堆无关中点冒充折面。",
  "【Void→Fitout·硬】结构只做主空轮廓与连通；口内后退墙/楼板/栏杆/玻璃/加厚一律留给造型档。禁止口不对就往洞里填细节。",
].join("");

export const STRUCTURAL_VOID_FIX = [
  "对照参考按主空组织方式选原语只修主空轮廓与连通：",
  "连续带：归纳折点→place_band_knots(knots=…)→push_band；局部洞用 Boolean/inset；整层退台用分段/缩进；中庭一次贯通。",
  "禁止均匀 densify 堆无关点；禁止只动角点；禁止再叠布尔；禁止口内填充。",
].join("");

/** True when a bevel= assignment is a positive number (not 0 / None / False). */
function hasNonZeroBevelKwarg(fragment: string): boolean {
  const m = String(fragment || "").match(
    /\bbevel\s*=\s*(None|False|True|[0-9]*\.?[0-9]+)/i,
  );
  if (!m) return false;
  const v = m[1];
  if (/^(None|False)$/i.test(v)) return false;
  if (/^True$/i.test(v)) return true;
  return Number(v) > 0;
}

/**
 * Any Bevel is forbidden: mass-* / detail-* / facade-* / cue-* / helpers.
 * Keep name for API stability (gates still call detectMassBevelSpam).
 */
export function detectMassBevelSpam(script: string): boolean {
  const s = String(script || "");
  if (!s.trim()) return false;

  // Factory default bevel=… on box/mass helpers.
  const boxDef = s.match(/def\s+(?:box|mass|beam|part)\s*\(([^)]*)\)/i);
  if (boxDef && hasNonZeroBevelKwarg(boxDef[1])) {
    return true;
  }

  // Call-site bevel= kwargs (any object name).
  if (
    /(?:box|add_box|mass|beam|part)\([^)]*\bbevel\s*=/i.test(s) &&
    hasNonZeroBevelKwarg(s)
  ) {
    // Narrow: only flag when a call fragment has non-zero bevel=
    const callRe =
      /(?:box|add_box|mass|beam|part)\(\s*['"][^'"]+['"]([^)]*)\)/gi;
    let m: RegExpExecArray | null;
    while ((m = callRe.exec(s))) {
      if (hasNonZeroBevelKwarg(m[1])) return true;
    }
  }

  // Modifier / operator Bevel — including detail-/facade-/cue-* light bevels.
  if (
    /modifiers\.new\([^)]*BEVEL/i.test(s) ||
    /mod\.type\s*=\s*['"]BEVEL['"]/i.test(s) ||
    /bevel_edges\s*\(/i.test(s) ||
    /bpy\.ops\.mesh\.bevel\b/i.test(s)
  ) {
    return true;
  }

  return false;
}

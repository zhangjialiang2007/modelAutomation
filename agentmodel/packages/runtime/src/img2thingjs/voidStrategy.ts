/**
 * Generic void-strategy lock — declare organization + primitive before sculpting.
 * Prevents burning rounds on the wrong op family (e.g. local Boolean notches
 * when the reference needs a continuous-band displace).
 */
import fs from "node:fs";
import path from "node:path";
import {
  countBooleanDifferenceSites,
  detectDisplaceMissingEdgeControls,
  scriptHasEdgeControlDensity,
  scriptHasFoldPointControls,
  scriptHasStructuralBoolean,
  scriptHasStructuralDisplaceCraft,
  STRUCTURAL_VOID_FIX,
} from "./structuralVoid";

export const VOID_STRATEGY_SCHEMA = "img2blender.void-strategy.v1" as const;
export const VOID_STRATEGY_REL = "reviews/void-strategy.json";

/** How primary voids are organized (inferred from reference — not building type). */
export type VoidOrganization =
  | "continuous_band"
  | "local_openings"
  | "storey_setback"
  | "courtyard"
  | "mixed";

/** Operation family that should realize that organization. */
export type VoidPrimitive =
  | "displace"
  | "boolean"
  | "mass_split"
  | "through_void";

export type VoidStrategyV1 = {
  schema: typeof VOID_STRATEGY_SCHEMA | string;
  organization: VoidOrganization;
  primitive: VoidPrimitive;
  /** Why this pair was chosen (short). */
  rationale?: string;
  /** Force full primary-void rebuild; stop local Boolean patches. */
  requireRebuild?: boolean;
  /** Consecutive structural review fails when this was last updated. */
  structuralFailStreak?: number;
  updatedAt: string;
  source?: "script" | "escalation" | "unstick" | "manual";
};

const ORG_SET = new Set<VoidOrganization>([
  "continuous_band",
  "local_openings",
  "storey_setback",
  "courtyard",
  "mixed",
]);

/** Exported for void-brief validation (same organization enum). */
export const ORG_SET_FOR_BRIEF = ORG_SET;

const PRIM_SET = new Set<VoidPrimitive>([
  "displace",
  "boolean",
  "mass_split",
  "through_void",
]);

/** Default primitive for each organization (generic mapping). */
export function preferredPrimitiveFor(
  org: VoidOrganization,
): VoidPrimitive {
  switch (org) {
    case "continuous_band":
      return "displace";
    case "local_openings":
      return "boolean";
    case "storey_setback":
      return "mass_split";
    case "courtyard":
      return "through_void";
    case "mixed":
      return "displace";
    default:
      return "boolean";
  }
}

export function voidStrategyFullPath(caseDirPath: string): string {
  return path.join(caseDirPath, ...VOID_STRATEGY_REL.split("/"));
}

export function loadVoidStrategy(
  caseDirPath: string,
): VoidStrategyV1 | null {
  const full = voidStrategyFullPath(caseDirPath);
  if (!fs.existsSync(full)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as VoidStrategyV1;
    if (!ORG_SET.has(raw.organization) || !PRIM_SET.has(raw.primitive)) {
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

export function saveVoidStrategy(
  caseDirPath: string,
  doc: Omit<VoidStrategyV1, "schema" | "updatedAt"> & {
    schema?: string;
    updatedAt?: string;
  },
): VoidStrategyV1 {
  const out: VoidStrategyV1 = {
    schema: VOID_STRATEGY_SCHEMA,
    organization: doc.organization,
    primitive: doc.primitive,
    rationale: doc.rationale,
    requireRebuild: doc.requireRebuild,
    structuralFailStreak: doc.structuralFailStreak,
    source: doc.source,
    updatedAt: doc.updatedAt || new Date().toISOString(),
  };
  const full = voidStrategyFullPath(caseDirPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, `${JSON.stringify(out, null, 2)}\n`, "utf8");
  return out;
}

/** Parse VOID_ORGANIZATION / VOID_PRIMITIVE assignments from build_scene.py. */
export function parseVoidStrategyFromScript(script: string): {
  organization: VoidOrganization | null;
  primitive: VoidPrimitive | null;
} {
  const orgM = script.match(
    /VOID_ORGANIZATION\s*=\s*['"](continuous_band|local_openings|storey_setback|courtyard|mixed)['"]/i,
  );
  const primM = script.match(
    /VOID_PRIMITIVE\s*=\s*['"](displace|boolean|mass_split|through_void)['"]/i,
  );
  const organization = orgM
    ? (orgM[1].toLowerCase() as VoidOrganization)
    : null;
  const primitive = primM
    ? (primM[1].toLowerCase() as VoidPrimitive)
    : null;
  return { organization, primitive };
}

/**
 * Infer organization hints from review issues/fix (generic keywords).
 * Used only to escalate wrong-primitive — never as a building-type taxonomy.
 */
export function inferOrganizationFromReviewText(text: string): VoidOrganization | null {
  const t = String(text || "");
  if (/中庭|内院|围合挖空|courtyard/i.test(t)) return "courtyard";
  if (/整层退台|错位体块|setback|分层\s*mass/i.test(t)) return "storey_setback";
  if (
    /连续|绕角|贯通带|环绕|斜带|螺旋带|一条.*带|组织方式|转角衔接|母题组织/i.test(
      t,
    )
  ) {
    return "continuous_band";
  }
  if (/局部洞|门洞|窗洞|入口凹|local/i.test(t)) return "local_openings";
  return null;
}

/** Whether script craft matches the declared/required primitive family. */
export function scriptMatchesPrimitive(
  script: string,
  primitive: VoidPrimitive,
): { ok: boolean; reason: string } {
  const hasBool = scriptHasStructuralBoolean(script);
  const hasDisp = scriptHasStructuralDisplaceCraft(script);
  const hasMassSplit =
    /STEP_FOOTPRINT|mass-.*(?:upper|lower|mid|setback|terrace)|VOID_PRIMITIVE\s*=\s*['"]mass_split['"]/i.test(
      script,
    ) &&
    (/add_box\([^)]*mass-/i.test(script) || hasDisp || hasBool);
  const hasThrough =
    /through.?void|courtyard|中庭|内院/i.test(script) && (hasBool || hasDisp);

  if (primitive === "displace") {
    if (!hasDisp) {
      return {
        ok: false,
        reason:
          "策略原语=displace（折点插环后再推面），但脚本几乎只有 Boolean 局部挖口。" +
          "须 place_band_knots/insert_control_loops + push_band/inset，禁止多段局部 Boolean 硬凑。",
      };
    }
    const edge = detectDisplaceMissingEdgeControls(script);
    if (edge.missing) {
      return { ok: false, reason: edge.reason };
    }
    if (
      !scriptHasEdgeControlDensity(script) &&
      !/place_band_knots|insert_control_loops/i.test(script)
    ) {
      return {
        ok: false,
        reason:
          "策略原语=displace 须在关键折点插控制环（place_band_knots / VOID_BAND_KNOTS），再推拉；禁止只动八角点，禁止均匀 densify 堆无关中点。",
      };
    }
    return { ok: true, reason: "" };
  }
  if (primitive === "boolean") {
    if (hasBool) return { ok: true, reason: "" };
    return {
      ok: false,
      reason: "策略原语=boolean，但脚本未见 Boolean DIFFERENCE / boolean_difference。",
    };
  }
  if (primitive === "mass_split") {
    if (hasMassSplit || hasDisp) return { ok: true, reason: "" };
    return {
      ok: false,
      reason:
        "策略原语=mass_split（分层/错位），脚本未见分层 mass 或整体缩进；禁止用碎布尔冒充退台。",
    };
  }
  // through_void
  if (hasThrough || (hasBool && !/for\s+\w+\s+in\s+range\s*\(\s*[4-9]/i.test(script))) {
    return { ok: true, reason: "" };
  }
  return {
    ok: false,
    reason:
      "策略原语=through_void（一次贯通），脚本未见单次贯通挖空；禁止多刀斜切凑中庭。",
  };
}

export function assertStructuralVoidStrategy(params: {
  script: string;
  caseDir: string;
}): VoidStrategyV1 {
  const parsed = parseVoidStrategyFromScript(params.script);
  if (!parsed.organization || !parsed.primitive) {
    throw new Error(
      "structural-pass 须先声明主空策略（通用）：在 scripts/build_scene.py 写入\n" +
        "  VOID_ORGANIZATION = 'continuous_band'|'local_openings'|'storey_setback'|'courtyard'|'mixed'\n" +
        "  VOID_BAND_COUNT = 3  # 与 reviews/void-brief.json 对齐\n" +
        "  VOID_DEPTH_CLASS = 'deep'  # shallow|deep|through\n" +
        "  VOID_WRAP_EXTENT = 'full_perimeter'  # one_face|corner|full_perimeter\n" +
        "  VOID_PITCH_FAMILY = 'ascending_wrap'  # ascending_wrap|stacked_setback|irregular|none\n" +
        "  VOID_PRIMITIVE = 'displace'|'boolean'|'mass_split'|'through_void'\n" +
        "对照参考归纳组织方式后选原语：连续带→displace；局部洞→boolean；整层退台→mass_split；中庭→through_void。" +
        "禁止未声明就堆局部 Boolean。",
    );
  }
  const preferred = preferredPrimitiveFor(parsed.organization);
  // Hard mismatch: continuous_band must not pick boolean-only as strategy.
  if (
    parsed.organization === "continuous_band" &&
    parsed.primitive === "boolean"
  ) {
    throw new Error(
      "主空组织=continuous_band 时原语须为 displace（插边/推面），不能声明 boolean。" +
        "局部 Boolean 挖口无法表达连续绕角带；请改 VOID_PRIMITIVE='displace' 并按位移原语重捏。",
    );
  }
  if (
    parsed.organization === "courtyard" &&
    parsed.primitive === "boolean" &&
    /for\s+\w+\s+in\s+range\s*\(\s*[4-9]/i.test(params.script)
  ) {
    throw new Error(
      "主空组织=courtyard 应一次贯通（through_void），禁止 range 循环多刀布尔凑空隙。",
    );
  }

  const bandM = params.script.match(/VOID_BAND_COUNT\s*=\s*(\d+)/i);
  const bandCount = bandM ? Math.round(Number(bandM[1])) : null;
  const minimalLocal =
    parsed.organization === "local_openings" && bandCount === 0;
  if (!minimalLocal) {
    const match = scriptMatchesPrimitive(params.script, parsed.primitive);
    if (!match.ok) {
      throw new Error(`structural-pass 被拒（策略原语不符）：${match.reason}`);
    }
  }

  const consistency = checkVoidOrganizationConsistency(params.script);
  if (!consistency.ok) {
    throw new Error(`structural-pass 被拒（组织一致性）：${consistency.reason}`);
  }

  // Mild warn path: organization vs preferred — allow mixed/override but persist.
  const rationale =
    parsed.primitive === preferred
      ? `组织 ${parsed.organization} → 原语 ${parsed.primitive}`
      : `组织 ${parsed.organization} 选用 ${parsed.primitive}（默认可选 ${preferred}）`;

  return saveVoidStrategy(params.caseDir, {
    organization: parsed.organization,
    primitive: parsed.primitive,
    rationale,
    requireRebuild: false,
    source: "script",
  });
}

/**
 * After structural review fails: escalate to wrong-primitive rebuild when
 * the script is stuck on Boolean-only local notches.
 */
export function escalateVoidStrategyAfterStructuralFail(params: {
  caseDir: string;
  script: string;
  issues: string[];
  fix: string[];
  consecutiveFails: number;
}): {
  escalated: boolean;
  strategy: VoidStrategyV1 | null;
  forcedFix: string;
} {
  const text = [...params.issues, ...params.fix].join(" ");
  const inferred =
    inferOrganizationFromReviewText(text) ||
    parseVoidStrategyFromScript(params.script).organization ||
    loadVoidStrategy(params.caseDir)?.organization ||
    null;

  const boolOnly =
    scriptHasStructuralBoolean(params.script) &&
    !scriptHasStructuralDisplaceCraft(params.script);

  const orgNeedsDisplace =
    inferred === "continuous_band" ||
    inferred === "mixed" ||
    (!inferred &&
      params.consecutiveFails >= 2 &&
      boolOnly &&
      /组织|转角|连续|绕|带|衔接|同类|母题/i.test(text));

  if (params.consecutiveFails < 2 || !boolOnly || !orgNeedsDisplace) {
    return {
      escalated: false,
      strategy: loadVoidStrategy(params.caseDir),
      forcedFix: "",
    };
  }

  const strategy = saveVoidStrategy(params.caseDir, {
    organization: inferred || "continuous_band",
    primitive: "displace",
    rationale:
      "结构验收连续失败且脚本仍是 Boolean 局部挖口：升级为 displace 整段重捏主空",
    requireRebuild: true,
    structuralFailStreak: params.consecutiveFails,
    source: "escalation",
  });

  const forcedFix =
    `【换原语·硬】已连续结构失败 ${params.consecutiveFails} 次且仍用局部 Boolean：` +
    `立刻改 VOID_ORGANIZATION='${strategy.organization}' VOID_PRIMITIVE='displace'，` +
    `从干净主量对照参考列出折点 knots，place_band_knots 只在拐点插环，再 push_band 整段重捏；` +
    `禁止均匀 densify、禁止只动角点、禁止再对齐两侧局部缺口。` +
    STRUCTURAL_VOID_FIX;

  return { escalated: true, strategy, forcedFix };
}

export const VOID_STRATEGY_DECLARE_HINT = [
  "【主空策略·硬·通用】结构动手前必须在 build_scene.py 声明：",
  "VOID_ORGANIZATION=continuous_band|local_openings|storey_setback|courtyard|mixed；",
  "VOID_PRIMITIVE=displace|boolean|mass_split|through_void。",
  "选错原语会空转：连续带却用局部 Boolean → 验收永不放行；失败≥2 次将强制换 displace 整段重捏。",
].join("");

/**
 * Deterministic organization↔craft consistency (generic).
 * Vision alone often passes on "has big cuts"; this blocks false structural release.
 */
export function looksLikeLocalFacadeNotches(script: string): boolean {
  const boolN = countBooleanDifferenceSites(script);
  const hasKnots = scriptHasFoldPointControls(script);
  const hasBandPull = /push_band|place_band_knots|insert_control_loops/i.test(
    script,
  );
  const localHits = (
    script.match(
      /cut-?front|front-?cut|front-?recess|wedge|斜楔|斜切|diagonal.?cut|cutter|大口|楔形/gi,
    ) || []
  ).length;
  if (hasKnots && hasBandPull && boolN <= 1) return false;
  if (boolN >= 2 && !hasKnots) return true;
  if (boolN >= 1 && localHits >= 2 && !hasBandPull) return true;
  if (/BOOLEAN|boolean_difference|DIFFERENCE/i.test(script) && !hasKnots && !hasBandPull) {
    return boolN >= 1;
  }
  return false;
}

export function looksLikeContinuousBandCraft(script: string): boolean {
  return (
    scriptHasFoldPointControls(script) &&
    /push_band|inset_faces|add_edge_loops|densify_edges/i.test(script)
  );
}

/**
 * Hard check: declared VOID_ORGANIZATION must match craft family.
 * Used to override false vision pass and to block form advancement.
 */
export function checkVoidOrganizationConsistency(script: string): {
  ok: boolean;
  reason: string;
  organization: VoidOrganization | null;
} {
  const { organization, primitive } = parseVoidStrategyFromScript(script);
  if (!organization || !primitive) {
    return {
      ok: false,
      organization: null,
      reason:
        "缺少 VOID_ORGANIZATION / VOID_PRIMITIVE 声明，结构不得放行到造型。",
    };
  }

  if (organization === "continuous_band") {
    if (primitive !== "displace") {
      return {
        ok: false,
        organization,
        reason:
          "声明 continuous_band 但原语不是 displace：连续折带不能靠局部 Boolean 楔形大口交差。",
      };
    }
    if (!looksLikeContinuousBandCraft(script) || looksLikeLocalFacadeNotches(script)) {
      return {
        ok: false,
        organization,
        reason:
          "声明 continuous_band，但脚本仍像立面局部大口/楔形布尔，缺少折点 knots + push_band 连续带塑形。" +
          "组织方式未同类 → 结构不得 pass、禁止进造型。须 place_band_knots 后推面重捏主空。",
      };
    }
  }

  const bandM = script.match(/VOID_BAND_COUNT\s*=\s*(\d+)/i);
  const bandCount = bandM ? Math.round(Number(bandM[1])) : null;
  const minimalLocal = organization === "local_openings" && bandCount === 0;

  if (organization === "local_openings") {
    // Minimal void (no major belts): do not force boolean craft — paint/entry later.
    if (minimalLocal) {
      /* ok: local_openings + bandCount 0 */
    } else if (
      !scriptHasStructuralBoolean(script) &&
      !/inset_faces|真 inset|recess\(/i.test(script)
    ) {
      return {
        ok: false,
        organization,
        reason:
          "声明 local_openings 但未见 Boolean/inset 局部洞口痕迹。",
      };
    }
  }

  if (organization === "courtyard") {
    if (
      countBooleanDifferenceSites(script) >= 4 &&
      /for\s+\w+\s+in\s+range\s*\(\s*[4-9]/i.test(script)
    ) {
      return {
        ok: false,
        organization,
        reason:
          "声明 courtyard 却用循环多刀布尔凑空隙；应一次贯通 through_void。",
      };
    }
  }

  if (organization === "storey_setback") {
    if (looksLikeLocalFacadeNotches(script) && !/mass-.*(?:upper|lower|mid|setback)|STEP_/i.test(script)) {
      return {
        ok: false,
        organization,
        reason:
          "声明 storey_setback 但脚本像局部立面挖口，未见分层 mass/整体缩进。",
      };
    }
  }

  // No major belts: skip primitive craft match (boolean/displace not required).
  if (!minimalLocal) {
    const primMatch = scriptMatchesPrimitive(script, primitive);
    if (!primMatch.ok) {
      return { ok: false, organization, reason: primMatch.reason };
    }
  }

  return { ok: true, organization, reason: "" };
}

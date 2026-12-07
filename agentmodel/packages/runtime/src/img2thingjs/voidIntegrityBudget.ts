/**
 * Shared budget so thin-core hard gate and section-probe depth do not fight.
 *
 * Physics: mid-slice must stay connected (thin-core). Continuous wrap bands
 * should use shallow displace — deep Boolean wrap easily drops mid-slice under
 * 0.28×short while still failing the probe (no clean Z bands).
 */
import type { VoidBriefParams } from "./voidBrief";

/** Default: mid XY extent must be ≥ shortSide × this. */
export const THIN_CORE_RATIO_DEFAULT = 0.28;
/** Displace / push_band craft: slightly more permissive (avoid shallow-band deadlock). */
export const THIN_CORE_RATIO_DISPLACE = 0.2;

/** Local extent minima below this count as recess bands (was 0.92 — missed shallow). */
export const SECTION_BAND_EXTENT_CEIL = 0.985;
/** Ignore noise wiggles below this recess ratio. */
export const SECTION_BAND_MIN_RECESS = 0.02;

export function scriptUsesDisplaceVoid(script: string): boolean {
  return (
    /VOID_PRIMITIVE\s*=\s*['"]displace['"]/i.test(script) ||
    /\bpush_band\s*\(/.test(script) ||
    /\bplace_band_knots\s*\(/.test(script) ||
    /geom_ops\.inset_faces\s*\(/.test(script)
  );
}

export function thinCoreFailRatio(params: {
  script: string;
  booleanCutCount: number;
  boolStackRisk: boolean;
}): number {
  if (params.boolStackRisk || params.booleanCutCount >= 3) {
    return THIN_CORE_RATIO_DEFAULT;
  }
  if (scriptUsesDisplaceVoid(params.script)) {
    return THIN_CORE_RATIO_DISPLACE;
  }
  return THIN_CORE_RATIO_DEFAULT;
}

export type VoidIntegrityBlock = {
  /** Forbid review / force rewrite. */
  hard: boolean;
  /** Thin mid-slice with displace craft — warn but allow review + section probe. */
  softThinCore: boolean;
  /** Fragment islands that look like scrap / post-release noise — warn only. */
  softFragment?: boolean;
  kind:
    | "fragmented"
    | "fragmented_soft"
    | "bool_stack"
    | "thin_core"
    | "thin_core_soft"
    | null;
};

/**
 * Boolean-stack always hard-block.
 * Fragmented: hard during active structural carve; soft when already past
 * structural / released / displace craft (tiny boolean scraps false-positive).
 * Thin-core alone with displace craft → soft (let section probe / vision judge).
 * Thin-core with heavy Boolean → hard (减凹深或改 displace).
 */
export function classifyVoidIntegrityBlock(params: {
  thinCore: boolean;
  fragmentedMass: boolean;
  boolStackRisk: boolean;
  script: string;
  booleanCutCount: number;
  /** Form / released / displace: do not hard-yank on island count alone. */
  softFragment?: boolean;
}): VoidIntegrityBlock {
  if (params.boolStackRisk) {
    return { hard: true, softThinCore: false, kind: "bool_stack" };
  }
  if (params.fragmentedMass) {
    const soft =
      params.softFragment === true ||
      scriptUsesDisplaceVoid(params.script);
    if (soft) {
      return {
        hard: false,
        softThinCore: false,
        softFragment: true,
        kind: "fragmented_soft",
      };
    }
    return { hard: true, softThinCore: false, kind: "fragmented" };
  }
  if (!params.thinCore) {
    return { hard: false, softThinCore: false, kind: null };
  }
  const displaceOk =
    scriptUsesDisplaceVoid(params.script) && params.booleanCutCount <= 2;
  if (displaceOk) {
    return { hard: false, softThinCore: true, kind: "thin_core_soft" };
  }
  return { hard: true, softThinCore: false, kind: "thin_core" };
}

/**
 * continuous_band + deep/through fights thin-core. Prefer shallow displace brief.
 */
export function clampVoidBriefDepthForBandOrg(
  brief: VoidBriefParams,
): VoidBriefParams {
  if (
    brief.organization === "continuous_band" &&
    (brief.depthClass === "deep" || brief.depthClass === "through")
  ) {
    return { ...brief, depthClass: "shallow" };
  }
  return brief;
}

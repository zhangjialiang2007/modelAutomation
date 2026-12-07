/**
 * Deterministic structural void section probe — sample mass XY extent vs Z,
 * estimate bandCount / depthClass / wrapExtent without vision.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import {
  alignBandHeightsNorm,
  type VoidBriefParams,
  type VoidDepthClass,
  type VoidWrapExtent,
} from "./voidBrief";
import {
  SECTION_BAND_EXTENT_CEIL,
  SECTION_BAND_MIN_RECESS,
} from "./voidIntegrityBudget";
/** Local resolve to avoid circular import with blender.ts → stageReview. */
function resolveBlenderExe(override?: string | null): string | null {
  const candidates: string[] = [];
  const push = (raw: string) => {
    const p = String(raw || "").trim();
    if (!p) return;
    candidates.push(p);
    if (!/\.exe$/i.test(p) && !p.toLowerCase().endsWith("blender")) {
      candidates.push(path.join(p, "blender.exe"));
      candidates.push(path.join(p, "blender"));
    }
  };
  push(override || process.env.BLENDER_PATH || "");
  if (process.platform === "win32") {
    const pf = process.env["ProgramFiles"] || "C:\\Program Files";
    const foundation = path.join(pf, "Blender Foundation");
    if (fs.existsSync(foundation)) {
      try {
        for (const d of fs
          .readdirSync(foundation, { withFileTypes: true })
          .filter((x) => x.isDirectory() && /^Blender/i.test(x.name))
          .map((x) => x.name)
          .sort()
          .reverse()) {
          candidates.push(path.join(foundation, d, "blender.exe"));
        }
      } catch {
        /* ignore */
      }
    }
  } else {
    candidates.push(
      "/usr/bin/blender",
      "/usr/local/bin/blender",
      "/Applications/Blender.app/Contents/MacOS/Blender",
    );
  }
  for (const c of candidates) {
    try {
      if (c && fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    } catch {
      /* ignore */
    }
  }
  try {
    const which = process.platform === "win32" ? "where" : "which";
    const name = process.platform === "win32" ? "blender.exe" : "blender";
    const out = String(execFileSync(which, [name], { encoding: "utf8" }))
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((s) => s && fs.existsSync(s));
    return out || null;
  } catch {
    return null;
  }
}

export const VOID_SECTION_PROBE_SCHEMA =
  "img2blender.void-section-probe.v1" as const;
export const VOID_SECTION_PROBE_REL = "reviews/void-section-probe.json";

export type VoidSectionProbeV1 = {
  schema: typeof VOID_SECTION_PROBE_SCHEMA | string;
  ok: boolean;
  bandCount: number;
  /** Normalized Z centers of detected recess bands (0=foot, 1=crown). */
  bandHeightsNorm?: number[];
  depthClass: VoidDepthClass;
  wrapExtent: VoidWrapExtent;
  maxRecessRatio: number;
  samples: Array<{ zNorm: number; extentRatio: number; wrapSides: number }>;
  reason?: string;
  updatedAt: string;
};

export function voidSectionProbeFullPath(caseDirPath: string): string {
  return path.join(caseDirPath, ...VOID_SECTION_PROBE_REL.split("/"));
}

export function loadVoidSectionProbe(
  caseDirPath: string,
): VoidSectionProbeV1 | null {
  const full = voidSectionProbeFullPath(caseDirPath);
  if (!fs.existsSync(full)) return null;
  try {
    return JSON.parse(fs.readFileSync(full, "utf8")) as VoidSectionProbeV1;
  } catch {
    return null;
  }
}

function depthClassFromRatio(ratio: number): VoidDepthClass {
  // ratio = max inset / half-min-footprint
  if (ratio >= 0.45) return "through";
  if (ratio >= 0.12) return "deep";
  return "shallow";
}

function wrapExtentFromSides(maxSides: number): VoidWrapExtent {
  if (maxSides >= 3) return "full_perimeter";
  if (maxSides >= 2) return "corner";
  return "one_face";
}

/**
 * Run Blender background probe on exports/model.blend.
 * Best-effort: returns null if Blender/blend unavailable.
 */
export async function runVoidSectionProbe(params: {
  caseDir: string;
  blenderExe?: string | null;
}): Promise<VoidSectionProbeV1 | null> {
  const caseDir = path.resolve(params.caseDir);
  const blend = path.join(caseDir, "exports", "model.blend");
  const reviews = path.join(caseDir, "reviews");
  fs.mkdirSync(reviews, { recursive: true });
  if (!fs.existsSync(blend)) return null;
  const exe = resolveBlenderExe(params.blenderExe);
  if (!exe) return null;

  const probePath = path.join(reviews, "_probe_void_sections.py");
  const outPath = path.join(reviews, "_probe_void_sections.json");
  const probe = `
import bpy, json, math
from mathutils import Vector
from pathlib import Path
out = Path(r${JSON.stringify(outPath)})
masses = [o for o in bpy.data.objects if o.type == "MESH" and o.name.startswith("mass-")]
if not masses:
    out.write_text(json.dumps({"ok": False, "reason": "no mass-*"}), encoding="utf-8")
    raise SystemExit(0)
# Prefer largest mass by volume proxy
def mass_size(o):
    pts = [o.matrix_world @ Vector(c) for c in o.bound_box]
    lo = Vector((min(p[i] for p in pts) for i in range(3)))
    hi = Vector((max(p[i] for p in pts) for i in range(3)))
    s = hi - lo
    return abs(s.x * s.y * s.z), lo, hi, s
ranked = sorted(((mass_size(o), o) for o in masses), key=lambda t: t[0][0], reverse=True)
(_, lo, hi, size), host = ranked[0]
z0, z1 = float(lo.z), float(hi.z)
h = max(z1 - z0, 1e-3)
half_min = max(min(abs(size.x), abs(size.y)) * 0.5, 1e-3)
# World-space verts
verts = [host.matrix_world @ v.co for v in host.data.vertices]
samples = []
n = 24
for i in range(n):
    t = (i + 0.5) / n
    zm = z0 + h * t
    band = max(h * 0.03, 0.2)
    xs, ys = [], []
    for p in verts:
        if abs(p.z - zm) <= band:
            xs.append(p.x)
            ys.append(p.y)
    if len(xs) < 6:
        samples.append({"zNorm": round(t, 4), "extentRatio": 1.0, "wrapSides": 0, "recessRatio": 0.0})
        continue
    w = max(xs) - min(xs)
    d = max(ys) - min(ys)
    ext = min(w, d)
    extent_ratio = ext / max(min(abs(size.x), abs(size.y)), 1e-3)
    # Inset vs full footprint: how many envelope sides look recessed
    margin = half_min * 0.04
    wrap = 0
    if min(xs) > lo.x + margin: wrap += 1
    if max(xs) < hi.x - margin: wrap += 1
    if min(ys) > lo.y + margin: wrap += 1
    if max(ys) < hi.y - margin: wrap += 1
    recess = max(0.0, 1.0 - extent_ratio)
    samples.append({
        "zNorm": round(t, 4),
        "extentRatio": round(extent_ratio, 4),
        "wrapSides": wrap,
        "recessRatio": round(recess, 4),
    })
# Detect local minima in extent_ratio as recess bands (sensitive to shallow displace)
mins = []
for i in range(1, len(samples) - 1):
    a, b, c = samples[i - 1]["extentRatio"], samples[i]["extentRatio"], samples[i + 1]["extentRatio"]
    recess_i = float(samples[i].get("recessRatio") or 0.0)
    if b <= a and b <= c and b < ${SECTION_BAND_EXTENT_CEIL} and recess_i >= ${SECTION_BAND_MIN_RECESS}:
        mins.append(i)
# Merge adjacent minima
bands = []
for idx in mins:
    if bands and idx - bands[-1] <= 2:
        # keep deeper
        prev = bands[-1]
        if samples[idx]["extentRatio"] < samples[prev]["extentRatio"]:
            bands[-1] = idx
    else:
        bands.append(idx)
band_count = len(bands)
band_heights = [round(float(samples[i]["zNorm"]), 3) for i in bands]
max_recess = max((s["recessRatio"] for s in samples), default=0.0)
# Map recess (1-extentRatio) to inset/half_min style depth ratio
depth_ratio = max_recess  # already relative to footprint min side
max_wrap = max((samples[i]["wrapSides"] for i in bands), default=max((s["wrapSides"] for s in samples), default=0))
out.write_text(
    json.dumps(
        {
            "ok": True,
            "bandCount": band_count,
            "bandHeightsNorm": band_heights,
            "maxRecessRatio": round(depth_ratio, 4),
            "maxWrapSides": max_wrap,
            "samples": samples,
        },
        ensure_ascii=False,
    ),
    encoding="utf-8",
)
print("VOID_SECTION_PROBE_OK", band_count, depth_ratio, max_wrap, band_heights)
`;
  fs.writeFileSync(probePath, probe, "utf8");
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        exe,
        ["--background", blend, "--python", probePath],
        { cwd: caseDir, windowsHide: true, env: { ...process.env } },
      );
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
        reject(new Error("void section probe timeout"));
      }, 90_000);
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`void section probe exit ${code}`));
      });
    });
  } catch {
    try {
      fs.unlinkSync(probePath);
    } catch {
      /* ignore */
    }
    return null;
  }

  let raw: {
    ok?: boolean;
    reason?: string;
    bandCount?: number;
    bandHeightsNorm?: number[];
    maxRecessRatio?: number;
    maxWrapSides?: number;
    samples?: VoidSectionProbeV1["samples"];
  };
  try {
    raw = JSON.parse(fs.readFileSync(outPath, "utf8"));
  } catch {
    return null;
  } finally {
    try {
      fs.unlinkSync(probePath);
      fs.unlinkSync(outPath);
    } catch {
      /* ignore */
    }
  }

  if (!raw.ok) {
    const fail: VoidSectionProbeV1 = {
      schema: VOID_SECTION_PROBE_SCHEMA,
      ok: false,
      bandCount: 0,
      bandHeightsNorm: [],
      depthClass: "shallow",
      wrapExtent: "one_face",
      maxRecessRatio: 0,
      samples: [],
      reason: raw.reason || "probe failed",
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(
      voidSectionProbeFullPath(caseDir),
      `${JSON.stringify(fail, null, 2)}\n`,
      "utf8",
    );
    return fail;
  }

  const maxRecessRatio = Number(raw.maxRecessRatio) || 0;
  const bandCount = Math.max(0, Math.round(Number(raw.bandCount) || 0));
  const bandHeightsNorm = Array.isArray(raw.bandHeightsNorm)
    ? raw.bandHeightsNorm
        .map((n) => Math.round(Math.max(0, Math.min(1, Number(n))) * 1000) / 1000)
        .filter((n) => Number.isFinite(n))
        .sort((a, b) => a - b)
        .slice(0, Math.max(bandCount, 0) || undefined)
    : [];
  const doc: VoidSectionProbeV1 = {
    schema: VOID_SECTION_PROBE_SCHEMA,
    ok: true,
    bandCount,
    bandHeightsNorm,
    depthClass: depthClassFromRatio(maxRecessRatio),
    wrapExtent: wrapExtentFromSides(Number(raw.maxWrapSides) || 0),
    maxRecessRatio,
    samples: Array.isArray(raw.samples) ? raw.samples : [],
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(
    voidSectionProbeFullPath(caseDir),
    `${JSON.stringify(doc, null, 2)}\n`,
    "utf8",
  );
  return doc;
}

export function probeParamsFromSection(
  probe: VoidSectionProbeV1,
): Partial<VoidBriefParams> {
  return {
    bandCount: probe.bandCount,
    depthClass: probe.depthClass,
    wrapExtent: probe.wrapExtent,
    ...(probe.bandHeightsNorm?.length
      ? { bandHeightsNorm: probe.bandHeightsNorm }
      : {}),
  };
}

/**
 * Hard mismatches vs brief. Band count may be ±0; depth/wrap/heights must match when probe ok.
 * If probe missing/failed → soft skip (vision still gates).
 */
export function alignSectionProbeToBrief(params: {
  brief: VoidBriefParams;
  probe: VoidSectionProbeV1 | null;
}): { ok: boolean; mismatches: string[]; skipped: boolean } {
  if (!params.probe || !params.probe.ok) {
    return { ok: true, mismatches: [], skipped: true };
  }
  const observed = probeParamsFromSection(params.probe);
  // For continuous_band / storey_setback, bandCount from mesh is meaningful.
  const checkBand =
    params.brief.organization === "continuous_band" ||
    params.brief.organization === "storey_setback" ||
    params.brief.organization === "mixed";
  const mismatches: string[] = [];
  if (checkBand && typeof observed.bandCount === "number") {
    if (Math.abs(observed.bandCount - params.brief.bandCount) >= 1) {
      mismatches.push(
        `截面探针 bandCount 不符：参考=${params.brief.bandCount} 探针=${observed.bandCount}`,
      );
    }
  }
  if (observed.depthClass && observed.depthClass !== params.brief.depthClass) {
    const bandCountOk =
      typeof observed.bandCount === "number" &&
      Math.abs(observed.bandCount - params.brief.bandCount) < 1;
    // shallow vs deep is hard; through vs deep soft-allow one way.
    // continuous_band: when band count matches and recesses exist, deep↔shallow
    // must not fight thin-core (prefer shallow displace over deep Boolean wrap).
    const soft =
      (params.brief.depthClass === "deep" &&
        observed.depthClass === "through") ||
      (params.brief.depthClass === "through" &&
        observed.depthClass === "deep") ||
      (params.brief.organization === "continuous_band" &&
        bandCountOk &&
        (params.probe.maxRecessRatio || 0) >= SECTION_BAND_MIN_RECESS &&
        ((params.brief.depthClass === "deep" &&
          observed.depthClass === "shallow") ||
          (params.brief.depthClass === "shallow" &&
            observed.depthClass === "deep")));
    if (!soft) {
      mismatches.push(
        `截面探针 depthClass 不符：参考=${params.brief.depthClass} 探针=${observed.depthClass}`,
      );
    }
  }
  if (observed.wrapExtent && observed.wrapExtent !== params.brief.wrapExtent) {
    // continuous_band + full_perimeter: never soft-allow corner-only.
    const soft =
      params.brief.organization !== "continuous_band" &&
      ((params.brief.wrapExtent === "full_perimeter" &&
        observed.wrapExtent === "corner") ||
        (params.brief.wrapExtent === "corner" &&
          observed.wrapExtent === "full_perimeter"));
    if (!soft) {
      mismatches.push(
        `截面探针 wrapExtent 不符：参考=${params.brief.wrapExtent} 探针=${observed.wrapExtent}` +
          (params.brief.organization === "continuous_band" &&
          params.brief.wrapExtent === "full_perimeter"
            ? "（连续折带须全周）"
            : ""),
      );
    }
  }
  // Vertical registration: only when brief declares heights.
  if (
    checkBand &&
    Array.isArray(params.brief.bandHeightsNorm) &&
    params.brief.bandHeightsNorm.length >= 1
  ) {
    const heightAlign = alignBandHeightsNorm({
      brief: params.brief.bandHeightsNorm,
      observed: observed.bandHeightsNorm,
    });
    for (const m of heightAlign.mismatches) {
      mismatches.push(`截面探针 ${m}`);
    }
  }
  return { ok: mismatches.length === 0, mismatches, skipped: false };
}

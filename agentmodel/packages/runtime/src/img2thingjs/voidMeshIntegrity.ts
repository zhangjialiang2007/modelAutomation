/**
 * Structural mass mesh integrity — reject jagged / non-manifold void shells
 * that match void-brief params but look broken in preview.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";

export const VOID_MESH_INTEGRITY_SCHEMA =
  "img2blender.void-mesh-integrity.v1" as const;
export const VOID_MESH_INTEGRITY_REL = "reviews/void-mesh-integrity.json";

export type VoidMeshIntegrityV1 = {
  schema: typeof VOID_MESH_INTEGRITY_SCHEMA | string;
  ok: boolean;
  host?: string;
  faceCount?: number;
  nonManifoldEdges?: number;
  zeroAreaFaces?: number;
  skinnyFaceRatio?: number;
  reason?: string;
  updatedAt: string;
};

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

export function voidMeshIntegrityFullPath(caseDirPath: string): string {
  return path.join(caseDirPath, ...VOID_MESH_INTEGRITY_REL.split("/"));
}

export function loadVoidMeshIntegrity(
  caseDirPath: string,
): VoidMeshIntegrityV1 | null {
  const full = voidMeshIntegrityFullPath(caseDirPath);
  if (!fs.existsSync(full)) return null;
  try {
    return JSON.parse(fs.readFileSync(full, "utf8")) as VoidMeshIntegrityV1;
  } catch {
    return null;
  }
}

/**
 * Probe largest mass-* for non-manifold edges, zero-area faces, skinny tris.
 * Soft-skip (ok=true, reason=skipped) when Blender/blend unavailable.
 */
export async function runVoidMeshIntegrityProbe(params: {
  caseDir: string;
  blenderExe?: string | null;
}): Promise<VoidMeshIntegrityV1 | null> {
  const caseDir = path.resolve(params.caseDir);
  const blend = path.join(caseDir, "exports", "model.blend");
  const reviews = path.join(caseDir, "reviews");
  fs.mkdirSync(reviews, { recursive: true });
  if (!fs.existsSync(blend)) return null;
  const exe = resolveBlenderExe(params.blenderExe);
  if (!exe) return null;

  const probePath = path.join(reviews, "_probe_void_mesh_integrity.py");
  const outPath = path.join(reviews, "_probe_void_mesh_integrity.json");
  const probe = `
import bpy, json, bmesh
from mathutils import Vector
from pathlib import Path
out = Path(r${JSON.stringify(outPath)})
masses = [o for o in bpy.data.objects if o.type == "MESH" and o.name.startswith("mass-")]
if not masses:
    out.write_text(json.dumps({"ok": False, "reason": "no mass-*"}), encoding="utf-8")
    raise SystemExit(0)

def vol_proxy(o):
    pts = [o.matrix_world @ Vector(c) for c in o.bound_box]
    lo = Vector((min(p[i] for p in pts) for i in range(3)))
    hi = Vector((max(p[i] for p in pts) for i in range(3)))
    s = hi - lo
    return abs(s.x * s.y * s.z)

host = sorted(masses, key=vol_proxy, reverse=True)[0]
bm = bmesh.new()
bm.from_mesh(host.data)
bm.faces.ensure_lookup_table()
bm.edges.ensure_lookup_table()
bm.verts.ensure_lookup_table()
non_manifold = sum(1 for e in bm.edges if not e.is_manifold)
zero_area = 0
skinny = 0
faces = list(bm.faces)
for f in faces:
    try:
        a = f.calc_area()
    except Exception:
        a = 0.0
    if a <= 1e-8:
        zero_area += 1
        continue
    # Skinny triangle / ngon proxy: min edge vs max edge
    lens = []
    vs = f.verts
    n = len(vs)
    for i in range(n):
        lens.append((vs[i].co - vs[(i + 1) % n].co).length)
    if not lens:
        continue
    mn, mx = min(lens), max(lens)
    if mx > 1e-8 and (mn / mx) < 0.04:
        skinny += 1
face_n = max(len(faces), 1)
skinny_ratio = skinny / face_n
bm.free()
# Thresholds: any non-manifold, or many zero-area, or >12% needle faces
ok = non_manifold == 0 and zero_area <= 2 and skinny_ratio <= 0.12
reason = ""
if not ok:
    bits = []
    if non_manifold:
        bits.append(f"非流形边={non_manifold}")
    if zero_area > 2:
        bits.append(f"零面积面={zero_area}")
    if skinny_ratio > 0.12:
        bits.append(f"细长碎面比={skinny_ratio:.2f}")
    reason = (
        "主空网格完整性失败（" + "；".join(bits) + "）。"
        "折带/凹口须干净连通面，禁止锯齿碎片、破面、飞刺三角。"
        "从干净主量按 place_band_knots→push_band 重捏，或 Boolean 后清理非流形。"
    )
out.write_text(
    json.dumps(
        {
            "ok": ok,
            "host": host.name,
            "faceCount": face_n,
            "nonManifoldEdges": non_manifold,
            "zeroAreaFaces": zero_area,
            "skinnyFaceRatio": round(skinny_ratio, 4),
            "reason": reason,
        },
        ensure_ascii=False,
    ),
    encoding="utf-8",
)
print("VOID_MESH_INTEGRITY", ok, host.name, non_manifold, zero_area, skinny_ratio)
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
        reject(new Error("void mesh integrity probe timeout"));
      }, 90_000);
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`void mesh integrity probe exit ${code}`));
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
    host?: string;
    faceCount?: number;
    nonManifoldEdges?: number;
    zeroAreaFaces?: number;
    skinnyFaceRatio?: number;
    reason?: string;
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

  const doc: VoidMeshIntegrityV1 = {
    schema: VOID_MESH_INTEGRITY_SCHEMA,
    ok: Boolean(raw.ok),
    host: raw.host,
    faceCount: Number(raw.faceCount) || 0,
    nonManifoldEdges: Number(raw.nonManifoldEdges) || 0,
    zeroAreaFaces: Number(raw.zeroAreaFaces) || 0,
    skinnyFaceRatio: Number(raw.skinnyFaceRatio) || 0,
    reason: raw.reason || "",
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(
    voidMeshIntegrityFullPath(caseDir),
    `${JSON.stringify(doc, null, 2)}\n`,
    "utf8",
  );
  return doc;
}

export function meshIntegrityFailReason(
  doc: VoidMeshIntegrityV1 | null,
): string | null {
  if (!doc) return null;
  if (doc.ok) return null;
  return (
    doc.reason ||
    "主空网格完整性失败：存在破面/非流形/细长碎面，须重捏干净折带。"
  );
}

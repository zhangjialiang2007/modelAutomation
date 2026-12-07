import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  execFileSync,
  spawn,
  type ChildProcess,
} from "node:child_process";
import { resolvePythonBin } from "./pythonBin";
import {
  detectScriptSyntaxFromCliError,
  saveLastGoodBuildScene,
} from "./scriptSyntax";
import {
  assessBlockoutMultiViewMass,
  blockoutStrategyCopy,
  filterBlockoutFixHintsForEvidence,
  listEvidenceElevations,
  missingEvidenceBlenderElevations,
  missingEvidenceBlenderMaps,
} from "./structuralParts";
import {
  detectBooleanStackRisk,
  detectMassBevelSpam,
  reconcileBooleanCutCount,
  scriptHasStructuralBoolean,
  scriptHasStructuralDisplaceCraft,
  scriptHasStructuralVoidCraft,
  STRUCTURAL_VOID_OP_RULE,
} from "./structuralVoid";
import {
  assessHighDetailFormCraft,
  detectWeakDetailPaint,
  modelingDetailPolicy,
  readModelingDetailFromDir,
} from "./modelingDetail";
import { resolveCurrentFormSubstage } from "./formSubstage";
import {
  pipelineStagesLabel,
  readPipelineStagesFromDir,
  type PipelineStages,
} from "./pipelineStages";
import {
  computeStageFingerprint,
  loadStageReview,
  resolvePendingStageReview,
  type StageReviewId,
} from "./stageReview";
import {
  isStructuralBestEffortReview,
  resolveNeedsStructuralWork,
} from "./structuralBestEffort";
import {
  classifyVoidIntegrityBlock,
  scriptUsesDisplaceVoid,
  thinCoreFailRatio,
} from "./voidIntegrityBudget";
import {
  equipmentMandatorySteps,
  isEquipmentCase,
  normalizeEquipmentSculptPassAlias,
  readEquipmentFamilyFromDir,
  readEquipmentPartsFromDir,
} from "./equipmentMode";
import { assessEquipmentScriptGate } from "./equipmentFamilies";

export type ModelingBackend = "thingjs" | "blender";

export const MODELING_BACKEND_REL = path.join(
  "reviews",
  "modeling-backend.json",
);

export function assertModelingBackend(raw: string): ModelingBackend {
  const k = String(raw || "")
    .trim()
    .toLowerCase();
  if (k === "blender") return "blender";
  if (k === "thingjs" || k === "" || k === "default") return "thingjs";
  throw new Error("建模后端须为 thingjs 或 blender");
}

export function readModelingBackendFromDir(dir: string): ModelingBackend {
  const full = path.join(dir, MODELING_BACKEND_REL);
  if (!fs.existsSync(full)) return "thingjs";
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as {
      backend?: string;
    };
    return assertModelingBackend(String(raw.backend || "thingjs"));
  } catch {
    return "thingjs";
  }
}

export function writeModelingBackendToDir(
  dir: string,
  backend: ModelingBackend,
): void {
  fs.mkdirSync(path.join(dir, "reviews"), { recursive: true });
  const doc = {
    schema: "img2thingjs.modeling-backend.v1",
    backend: assertModelingBackend(backend),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(
    path.join(dir, MODELING_BACKEND_REL),
    `${JSON.stringify(doc, null, 2)}\n`,
    "utf8",
  );
}

/** Common install locations + PATH / BLENDER_PATH. */
export function detectBlenderExecutable(
  override?: string | null,
): { exe: string | null; tried: string[] } {
  const tried: string[] = [];
  const candidates: string[] = [];

  const pushCandidate = (raw: string) => {
    const p = String(raw || "").trim();
    if (!p) return;
    candidates.push(p);
    // Allow BLENDER_PATH to be the install folder
    if (!/\.exe$/i.test(p) && !p.toLowerCase().endsWith("blender")) {
      candidates.push(path.join(p, "blender.exe"));
      candidates.push(path.join(p, "blender"));
    }
  };

  pushCandidate(override || process.env.BLENDER_PATH || "");

  if (process.platform === "win32") {
    const pf = process.env["ProgramFiles"] || "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const local = process.env.LOCALAPPDATA || "";
    for (const root of [pf, pf86, local]) {
      if (!root) continue;
      const foundation = path.join(root, "Blender Foundation");
      if (!fs.existsSync(foundation)) continue;
      try {
        const vers = fs
          .readdirSync(foundation, { withFileTypes: true })
          .filter((d) => d.isDirectory() && /^Blender/i.test(d.name))
          .map((d) => d.name)
          .sort()
          .reverse();
        for (const v of vers) {
          candidates.push(path.join(foundation, v, "blender.exe"));
        }
      } catch {
        /* ignore */
      }
    }
    // Portable / custom installs: E:\Blender43, D:\Blender, etc.
    for (const drive of ["E:", "D:", "F:", "C:"]) {
      try {
        const entries = fs.readdirSync(`${drive}\\`, { withFileTypes: true });
        for (const d of entries) {
          if (!d.isDirectory()) continue;
          if (!/^blender/i.test(d.name)) continue;
          candidates.push(path.join(`${drive}\\`, d.name, "blender.exe"));
        }
      } catch {
        /* ignore missing drive */
      }
    }
    candidates.push("blender.exe", "blender");
  } else {
    candidates.push(
      "/usr/bin/blender",
      "/usr/local/bin/blender",
      "/Applications/Blender.app/Contents/MacOS/Blender",
      "blender",
    );
  }

  for (const c of candidates) {
    tried.push(c);
    if (c === "blender" || c === "blender.exe") continue;
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) {
        return { exe: c, tried };
      }
    } catch {
      /* ignore */
    }
  }

  // Last resort: only claim PATH blender if resolvable (avoid fake exe → exit=1).
  const pathName = process.platform === "win32" ? "blender.exe" : "blender";
  tried.push(`PATH:${pathName}`);
  try {
    const which = process.platform === "win32" ? "where" : "which";
    const out = String(execFileSync(which, [pathName], { encoding: "utf8" }))
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((s) => s && fs.existsSync(s));
    if (out) return { exe: out, tried };
  } catch {
    /* not on PATH */
  }
  return { exe: null, tried };
}

export type BlenderBuildResult = {
  ok: boolean;
  exe: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  glbPath: string | null;
  glbExists: boolean;
};

/**
 * Run case scripts/build_scene.py headless:
 *   blender --background --python build_scene.py -- --case-dir <dir>
 */
export async function runBlenderCaseBuild(params: {
  caseDir: string;
  blenderExe?: string | null;
  timeoutMs?: number;
}): Promise<BlenderBuildResult> {
  const caseDir = path.resolve(params.caseDir);
  const script = path.join(caseDir, "scripts", "build_scene.py");
  if (!fs.existsSync(script)) {
    throw new Error(`缺少 Blender 脚本: ${script}`);
  }
  const detected = detectBlenderExecutable(params.blenderExe);
  const exe = detected.exe;
  if (!exe) {
    throw new Error(
      `未找到 Blender。请安装后设置环境变量 BLENDER_PATH，或把 blender 加入 PATH。已尝试: ${detected.tried.slice(0, 6).join("; ")}`,
    );
  }

  // Agent build_scene.py usually creates mass-* in memory but does NOT save.
  // Running it as --python alone then calling ensure-preview would reopen the
  // stale empty exports/model.blend and keep reporting 空场景 forever.
  const reviewsDir = path.join(caseDir, "reviews");
  fs.mkdirSync(reviewsDir, { recursive: true });
  fs.mkdirSync(path.join(caseDir, "exports"), { recursive: true });
  const wrapPath = path.join(reviewsDir, "_run_build_scene.py");
  const wrap = `
import bpy
from pathlib import Path
CASE = Path(r${JSON.stringify(caseDir)})
SCRIPT = CASE / "scripts" / "build_scene.py"
BLEND = CASE / "exports" / "model.blend"
GLB = CASE / "exports" / "model.glb"
BLEND.parent.mkdir(parents=True, exist_ok=True)
print("BUILD_WRAP_START", SCRIPT)
src = SCRIPT.read_text(encoding="utf-8")
# Provide argv-compatible case dir for scripts that parse --case-dir.
import sys
if "--" not in sys.argv:
    sys.argv.extend(["--", "--case-dir", str(CASE)])
elif "--case-dir" not in sys.argv:
    sys.argv.extend(["--case-dir", str(CASE)])
exec(compile(src, str(SCRIPT), "exec"), {"__name__": "__main__", "__file__": str(SCRIPT)})
meshes = [o.name for o in bpy.data.objects if o.type == "MESH"]
print("BUILD_WRAP_MESHES", len(meshes), meshes[:40])
bpy.ops.wm.save_as_mainfile(filepath=str(BLEND), check_existing=False)
try:
    bpy.ops.export_scene.gltf(
        filepath=str(GLB),
        export_format="GLB",
        use_selection=False,
        export_apply=True,
        export_animations=True,
    )
except Exception as ex:
    print("BUILD_WRAP_GLB_FAIL", ex)
print("BLENDER_BUILD_OK", BLEND, "glb", GLB.stat().st_size if GLB.is_file() else 0)
`;
  fs.writeFileSync(wrapPath, wrap, "utf8");

  const args = ["--background", "--python", wrapPath];
  // Ring-wrap form scripts often exceed 3 minutes on mid machines.
  const timeoutMs = params.timeoutMs ?? 300_000;

  const { stdout, stderr, exitCode } = await new Promise<{
    stdout: string;
    stderr: string;
    exitCode: number;
  }>((resolve, reject) => {
    const child = spawnBlenderProcess(exe, args, {
      cwd: caseDir,
      env: { ...process.env },
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      killBlenderChildTree(child);
      reject(new Error(`Blender 超时（>${timeoutMs}ms）`));
    }, timeoutMs);
    child.stdout?.on("data", (b) => {
      out += String(b);
      if (out.length > 200_000) out = out.slice(-150_000);
    });
    child.stderr?.on("data", (b) => {
      err += String(b);
      if (err.length > 200_000) err = err.slice(-150_000);
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(
        new Error(
          `无法启动 Blender（${exe}）: ${e.message}。请设置 BLENDER_PATH。`,
        ),
      );
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout: out, stderr: err, exitCode: code ?? 1 });
    });
  });

  // Agent scripts often skip GLB export / write form.png instead of blender-preview.png.
  // Always force stage still + GLB so the UI has something to show while iterating.
  let ensureNote = "";
  try {
    const ensured = await ensureBlenderPreviewArtifacts({
      caseDir,
      blenderExe: exe,
    });
    if (ensured.ok) ensureNote = "ensure-preview-ok";
    else ensureNote = `ensure-preview-fail:${ensured.error || "unknown"}`;
  } catch (err) {
    ensureNote = `ensure-preview-err:${err instanceof Error ? err.message : String(err)}`;
  }

  const glbPath = path.join(caseDir, "exports", "model.glb");
  const previewPath = path.join(caseDir, "renders", "blender-preview.png");
  const glbOnDisk = fs.existsSync(glbPath);
  const glbHasGeom = glbOnDisk && fs.statSync(glbPath).size > 512;
  const previewExists =
    fs.existsSync(previewPath) && fs.statSync(previewPath).size > 2048;
  // Blender often exits 0 even when the Python script threw — treat Traceback as fail.
  const scriptLog = `${stderr}\n${stdout}`;
  const scriptCrashed =
    /Traceback \(most recent call last\)/i.test(scriptLog) ||
    /AttributeError:|TypeError:|NameError:|RuntimeError:/i.test(scriptLog);
  // Empty blockout stub (132B GLB + gray still) is a valid kickoff — Agent fills mass-* next.
  // Do not require geom-sized GLB here or "开始 AI 建模" falsely fails.
  const buildOkMarker = /BLENDER_BUILD_OK/i.test(scriptLog);
  const ok =
    !scriptCrashed &&
    glbOnDisk &&
    ((exitCode === 0 && previewExists) ||
      (buildOkMarker &&
        (previewExists ||
          exitCode === 0 ||
          exitCode === 134 ||
          exitCode === 139)));
  // Always refresh objectNames from .blend — agent scripts often skip writing blender-build.json.
  try {
    await writeBlenderBuildSnapshot({
      caseDir,
      blenderExe: exe,
      ok,
      sculptPass: parseBlenderSculptPass(
        fs.existsSync(script) ? fs.readFileSync(script, "utf8") : "",
      ),
    });
  } catch {
    /* probe best-effort */
  }
  return {
    ok,
    exe,
    exitCode,
    stdout: `${stdout}\n[${ensureNote}]`,
    stderr,
    glbPath: glbOnDisk ? glbPath : null,
    glbExists: glbHasGeom,
  };
}

/**
 * Open exports/model.blend (or current glb) → always write:
 *   renders/blender-preview.png + exports/model.glb
 * so stage screenshot / GLB preview never stay blank during iteration.
 */
export async function ensureBlenderPreviewArtifacts(params: {
  caseDir: string;
  blenderExe?: string | null;
}): Promise<{ ok: boolean; error?: string }> {
  const caseDir = path.resolve(params.caseDir);
  const blend = path.join(caseDir, "exports", "model.blend");
  const glb = path.join(caseDir, "exports", "model.glb");
  if (!fs.existsSync(blend) && !fs.existsSync(glb)) {
    return { ok: false, error: "missing model.blend/glb" };
  }
  const detected = detectBlenderExecutable(params.blenderExe);
  const exe = detected.exe;
  if (!exe) return { ok: false, error: "no blender exe" };

  // Keep case preview shell in sync (explode UI, export buttons, etc.).
  try {
    syncBlenderPreviewHtml(caseDir);
  } catch {
    /* ignore */
  }

  const reviews = path.join(caseDir, "reviews");
  fs.mkdirSync(reviews, { recursive: true });
  fs.mkdirSync(path.join(caseDir, "renders"), { recursive: true });
  fs.mkdirSync(path.join(caseDir, "exports"), { recursive: true });
  const ensurePy = path.join(reviews, "_ensure_preview.py");
  const previewOut = path.join(caseDir, "renders", "blender-preview.png");
  const script = `
import bpy
from pathlib import Path
from mathutils import Vector
CASE = Path(r${JSON.stringify(caseDir)})
BLEND = CASE / "exports" / "model.blend"
GLB_IN = CASE / "exports" / "model.glb"
PREVIEW = CASE / "renders" / "blender-preview.png"
OUT_GLB = CASE / "exports" / "model.glb"
PREVIEW.parent.mkdir(parents=True, exist_ok=True)
if BLEND.is_file():
    bpy.ops.wm.open_mainfile(filepath=str(BLEND))
elif GLB_IN.is_file():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    bpy.ops.import_scene.gltf(filepath=str(GLB_IN))
else:
    raise SystemExit("no blend/glb")
scene = bpy.context.scene
meshes = [o for o in scene.objects if o.type == "MESH"]
# Camera: keep existing or frame meshes (full union AABB — stable for many-part scenes).
cam = scene.camera
if cam is None:
    bpy.ops.object.camera_add()
    cam = bpy.context.object
    cam.name = "ensure-cam"
    scene.camera = cam
cx = cy = cz = 0.0
span = 1.0
if meshes:
    xs, ys, zs = [], [], []
    for o in meshes:
        for c in o.bound_box:
            p = o.matrix_world @ Vector(c)
            xs.append(p.x); ys.append(p.y); zs.append(p.z)
    cx, cy, cz = (min(xs)+max(xs))/2, (min(ys)+max(ys))/2, (min(zs)+max(zs))/2
    span = max(max(xs)-min(xs), max(ys)-min(ys), max(zs)-min(zs), 1.0)
    # Flat CAD (low height vs plan span): raise camera or stills go empty gray.
    height = max(max(zs) - min(zs), 0.2)
    flat = height < span * 0.12
    if flat:
        cam.location = (cx + span * 0.55, cy - span * 1.05, max(span * 0.95, cz + 12.0))
    else:
        cam.location = (cx + span*1.35, cy - span*1.55, cz + span*0.85)
    direction = Vector((cx, cy, cz)) - cam.location
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    try:
        cam.data.clip_start = 0.1
        cam.data.clip_end = max(span * 20.0, 500.0)
    except Exception:
        pass
    if getattr(cam.data, "type", "") == "ORTHO":
        cam.data.ortho_scale = span * 1.35
# Four-side fill so preview is not one-sided / crushed black.
for o in list(scene.objects):
    if o.type == "LIGHT" and str(o.name).startswith("review-fill-"):
        bpy.data.objects.remove(o, do_unlink=True)
if meshes:
    ld = max(span * 2.2, 8.0)
    lz = cz + span * 0.85
    for name, loc in (
        ("review-fill-front", (cx, cy - ld, lz)),
        ("review-fill-rear", (cx, cy + ld, lz)),
        ("review-fill-right", (cx + ld, cy, lz)),
        ("review-fill-left", (cx - ld, cy, lz)),
        ("review-fill-top", (cx, cy, cz + max(span * 2.2, 10.0))),
    ):
        bpy.ops.object.light_add(type="SUN", location=loc)
        lit = bpy.context.object
        lit.name = name
        # Soft four-side fill: enough to read all elevations, not blown white.
        lit.data.energy = 0.85 if name != "review-fill-top" else 0.35
        direction = Vector((cx, cy, cz)) - lit.location
        lit.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
elif not any(o.type == "LIGHT" for o in scene.objects):
    bpy.ops.object.light_add(type="SUN", location=(20, -30, 40))
    bpy.context.object.data.energy = 1.2
if scene.world is None:
    scene.world = bpy.data.worlds.new("review-world")
try:
    scene.world.use_nodes = True
    bg = next((n for n in scene.world.node_tree.nodes if n.type == "BACKGROUND"), None)
    if bg:
        bg.inputs[0].default_value = (0.28, 0.28, 0.30, 1.0)
        bg.inputs[1].default_value = 0.45
    scene.world.color = (0.28, 0.28, 0.30)
except Exception:
    pass
_eng = None
for eng, prep in (
    ("CYCLES", lambda: (setattr(scene.cycles, "device", "CPU"), setattr(scene.cycles, "samples", 24))),
    ("BLENDER_WORKBENCH", None),
    ("BLENDER_EEVEE_NEXT", None),
    ("BLENDER_EEVEE", None),
):
    try:
        scene.render.engine = eng
        if prep:
            prep()
        _eng = eng
        break
    except Exception:
        continue
print("ENSURE_PREVIEW_ENGINE", _eng)
scene.render.resolution_x = 960
scene.render.resolution_y = 720
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
# Atomic still: avoid UI polling a half-written / mid-frame PNG (far-cam flash).
import os as _os
import shutil as _shutil
PREVIEW_TMP = PREVIEW.parent / "_blender-preview.tmp.png"
scene.render.filepath = str(PREVIEW_TMP)
bpy.ops.render.render(write_still=True)
try:
    if PREVIEW_TMP.is_file() and PREVIEW_TMP.stat().st_size > 2048:
        try:
            _os.replace(str(PREVIEW_TMP), str(PREVIEW))
        except Exception:
            _shutil.copyfile(str(PREVIEW_TMP), str(PREVIEW))
            try:
                PREVIEW_TMP.unlink()
            except Exception:
                pass
    elif PREVIEW_TMP.is_file():
        try:
            PREVIEW_TMP.unlink()
        except Exception:
            pass
except Exception as ex:
    print("ENSURE_PREVIEW_STILL_SWAP_FAIL", ex)
bpy.ops.export_scene.gltf(
    filepath=str(OUT_GLB),
    export_format="GLB",
    use_selection=False,
    export_apply=True,
    export_animations=True,
)
try:
    bpy.ops.wm.save_as_mainfile(filepath=str(BLEND), check_existing=False)
except Exception:
    pass
print("ENSURE_PREVIEW_OK", PREVIEW, "meshes", len(meshes), "glb", OUT_GLB.stat().st_size if OUT_GLB.is_file() else 0)
import os
os._exit(0)
`;
  fs.writeFileSync(ensurePy, script, "utf8");
  let ensureStdout = "";
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(exe, ["--background", "--python", ensurePy], {
        cwd: caseDir,
        windowsHide: true,
        env: { ...process.env },
      });
      let err = "";
      let out = "";
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
        reject(new Error("ensure preview timeout"));
      }, 120_000);
      child.stdout?.on("data", (b) => {
        out += String(b);
      });
      child.stderr?.on("data", (b) => {
        err += String(b);
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        ensureStdout = out;
        if (code === 0) resolve();
        else reject(new Error(`ensure exit ${code}: ${err.slice(-300)}`));
      });
    });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    try {
      fs.unlinkSync(ensurePy);
    } catch {
      /* ignore */
    }
  }
  const previewOk =
    fs.existsSync(previewOut) && fs.statSync(previewOut).size > 2048;
  const glbOnDisk = fs.existsSync(glb);
  // Empty starter has 0 meshes → tiny GLB is expected; stage still is what matters.
  const emptyOk = /\bmeshes 0\b/.test(ensureStdout);
  const glbOk = glbOnDisk && (emptyOk || fs.statSync(glb).size > 512);
  return {
    ok: previewOk && glbOk,
    error:
      previewOk && glbOk
        ? undefined
        : `preview/glb missing after ensure (preview=${previewOk} glb=${glbOnDisk})`,
  };
}

/**
 * Kill blender-xvfb / xvfb-run / blender as a group.
 * Plain child.kill() often leaves the real Blender hanging under the wrapper.
 */
function killBlenderChildTree(child: ChildProcess | null | undefined): void {
  if (!child?.pid) return;
  const pid = child.pid;
  try {
    if (process.platform === "win32") {
      try {
        execFileSync("taskkill", ["/pid", String(pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
      } catch {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
      }
      return;
    }
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }
    }
  } catch {
    /* ignore */
  }
}

/** Linux: new process group so kill(-pid) reaps xvfb-run → blender. */
function spawnBlenderProcess(
  exe: string,
  args: string[],
  opts: { cwd: string; env?: NodeJS.ProcessEnv },
): ChildProcess {
  const posix = process.platform !== "win32";
  return spawn(exe, args, {
    cwd: opts.cwd,
    windowsHide: true,
    env: opts.env ?? process.env,
    detached: posix,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * SIGKILL leftover blender / xvfb-run / orbit / build_scene whose cmdline
 * still references this case dir (orphans after a soft kill of the wrapper).
 */
function clearStaleBlenderForCase(caseDir: string): number {
  if (process.platform === "win32") return 0;
  const resolved = path.resolve(caseDir).replace(/\\/g, "/");
  const needles = Array.from(
    new Set(
      [resolved, caseDir.replace(/\\/g, "/"), path.basename(resolved)].filter(
        (s) => s && s.length >= 8,
      ),
    ),
  );
  let killed = 0;
  const self = process.pid;
  try {
    for (const ent of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(ent)) continue;
      const pid = Number(ent);
      if (!pid || pid === self) continue;
      let cmd = "";
      try {
        cmd = fs
          .readFileSync(path.join("/proc", ent, "cmdline"), "utf8")
          .replace(/\0/g, " ");
      } catch {
        continue;
      }
      if (!needles.some((n) => cmd.includes(n))) continue;
      const blenderish =
        /blender/i.test(cmd) ||
        /xvfb-run/i.test(cmd) ||
        /_review_orbit\.py/.test(cmd) ||
        /build_scene\.py/.test(cmd);
      if (!blenderish) continue;
      try {
        process.kill(pid, "SIGKILL");
        killed += 1;
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
  return killed;
}

/**
 * Orbit stills mode for stage review.
 * 全阶段统一 textured 标准（同采样/光照/机位），避免体块/结构 1spp 灰模噪点
 * 导致「浅凹看不清」空转；无贴图时仍烘焙可读灰壳。
 */
export function stageReviewOrbitMode(
  stage?: string | null,
): "solid" | "textured" {
  void stage;
  return "textured";
}

/** Stage-review orbit stills: top plan + two front corners only (always Cycles CPU). */
export const STAGE_REVIEW_ORBIT_FILES = [
  "review-top.png",
  "review-corner-front-right.png",
  "review-corner-front-left.png",
] as const;

/**
 * Stage-review helper: always Cycles CPU, low-res stills —
 * top + corner-front-right + corner-front-left only.
 */
export async function ensureStageReviewOrbitRenders(params: {
  caseDir: string;
  blenderExe?: string | null;
  /** material → textured mats; otherwise flatten to gray massing. */
  stage?: string | null;
}): Promise<{ ok: boolean; paths: string[]; error?: string; mode?: string }> {
  const caseDir = path.resolve(params.caseDir);
  const blend = path.join(caseDir, "exports", "model.blend");
  const glb = path.join(caseDir, "exports", "model.glb");
  if (!fs.existsSync(blend) && !fs.existsSync(glb)) {
    return { ok: false, paths: [], error: "missing model.blend/glb" };
  }
  const detected = detectBlenderExecutable(params.blenderExe);
  const exe = detected.exe;
  if (!exe) return { ok: false, paths: [], error: "no blender exe" };

  const orbitMode = stageReviewOrbitMode(params.stage);
  const reviews = path.join(caseDir, "reviews");
  const renders = path.join(caseDir, "renders");
  fs.mkdirSync(reviews, { recursive: true });
  fs.mkdirSync(renders, { recursive: true });
  const orbitPy = path.join(reviews, "_review_orbit.py");
  const outTop = path.join(renders, "review-top.png");
  const outCornerFR = path.join(renders, "review-corner-front-right.png");
  const outCornerFL = path.join(renders, "review-corner-front-left.png");
  const outPaths = [outTop, outCornerFR, outCornerFL];
  const script = `
import bpy
from pathlib import Path
from mathutils import Vector
CASE = Path(r${JSON.stringify(caseDir)})
BLEND = CASE / "exports" / "model.blend"
GLB_IN = CASE / "exports" / "model.glb"
OUTS = {
    "top": CASE / "renders" / "review-top.png",
    "corner_fr": CASE / "renders" / "review-corner-front-right.png",
    "corner_fl": CASE / "renders" / "review-corner-front-left.png",
}
for p in OUTS.values():
    p.parent.mkdir(parents=True, exist_ok=True)
print("REVIEW_ORBIT_BOOT", flush=True)
if BLEND.is_file():
    bpy.ops.wm.open_mainfile(filepath=str(BLEND))
elif GLB_IN.is_file():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    bpy.ops.import_scene.gltf(filepath=str(GLB_IN))
else:
    raise SystemExit("no blend/glb")
scene = bpy.context.scene
meshes = [o for o in scene.objects if o.type == "MESH"]
if not meshes:
    raise SystemExit("no meshes")
print("REVIEW_ORBIT_LOADED", len(meshes), flush=True)
xs, ys, zs = [], [], []
for o in meshes:
    for c in o.bound_box:
        p = o.matrix_world @ Vector(c)
        xs.append(p.x); ys.append(p.y); zs.append(p.z)
cx, cy, cz = (min(xs)+max(xs))/2, (min(ys)+max(ys))/2, (min(zs)+max(zs))/2
span = max(max(xs)-min(xs), max(ys)-min(ys), max(zs)-min(zs), 1.0)
cam = scene.camera
if cam is None:
    bpy.ops.object.camera_add()
    cam = bpy.context.object
    cam.name = "review-orbit-cam"
    scene.camera = cam
for o in list(scene.objects):
    if o.type == "LIGHT" and str(o.name).startswith("review-fill-"):
        bpy.data.objects.remove(o, do_unlink=True)
# Two diagonal suns aligned with the two corner review angles.
h = cz + span * 0.55
cd = span * 1.45
ld = max(span * 2.4, 10.0)
lz = cz + span * 1.1
for name, loc in (
    ("review-fill-corner-fr", (cx + ld, cy - ld, lz)),
    ("review-fill-corner-fl", (cx - ld, cy - ld, lz)),
):
    bpy.ops.object.light_add(type="SUN", location=loc)
    lit = bpy.context.object
    lit.name = name
    lit.data.energy = 1.4
    direction = Vector((cx, cy, cz)) - lit.location
    lit.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
if scene.world is None:
    scene.world = bpy.data.worlds.new("review-world")
scene.world.use_nodes = True
nt = scene.world.node_tree
bg = next((n for n in nt.nodes if n.type == "BACKGROUND"), None)
if bg is None:
    bg = nt.nodes.new("ShaderNodeBackground")
    out = next((n for n in nt.nodes if n.type == "OUTPUT_WORLD"), None)
    if out:
        nt.links.new(bg.outputs[0], out.inputs[0])
bg.inputs[0].default_value = (0.10, 0.11, 0.13, 1.0)
bg.inputs[1].default_value = 0.55
try:
    scene.world.color = (0.10, 0.11, 0.13)
except Exception:
    pass
REVIEW_MODE = ${JSON.stringify(orbitMode)}
# 全阶段 textured：有贴图保留；无贴图灰 Principled，避免 solid 1spp 顶视噪点误杀。
if REVIEW_MODE != "textured":
    for mat in list(bpy.data.materials):
        try:
            mat.use_nodes = False
            mat.diffuse_color = (0.72, 0.74, 0.78, 1.0)
        except Exception:
            pass
else:
    for mat in list(bpy.data.materials):
        try:
            if not mat.use_nodes or not mat.node_tree:
                mat.use_nodes = True
            has_img = any(n.type == "TEX_IMAGE" for n in mat.node_tree.nodes)
            if has_img:
                continue
            nt = mat.node_tree
            for n in list(nt.nodes):
                nt.nodes.remove(n)
            bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
            bsdf.inputs["Base Color"].default_value = (0.72, 0.74, 0.78, 1.0)
            try:
                bsdf.inputs["Roughness"].default_value = 0.55
            except Exception:
                pass
            out = nt.nodes.new("ShaderNodeOutputMaterial")
            nt.links.new(bsdf.outputs[0], out.inputs[0])
        except Exception:
            pass
# 顶视补光：浅凹/入口最吃顶光，降低「噪点看不清」误判
try:
    bpy.ops.object.light_add(type="SUN", location=(cx, cy, cz + max(span * 3.2, 14.0)))
    top_sun = bpy.context.object
    top_sun.name = "review-fill-top"
    top_sun.data.energy = 1.1
    direction = Vector((cx, cy, cz)) - top_sun.location
    top_sun.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
except Exception:
    pass
scene.render.engine = "CYCLES"
scene.cycles.device = "CPU"
# 全阶段统一 2spp（与造型/材质同档）
scene.cycles.samples = 2
_bounces = 2
try:
    scene.cycles.max_bounces = _bounces
    scene.cycles.diffuse_bounces = _bounces
    scene.cycles.glossy_bounces = _bounces
    scene.cycles.transmission_bounces = _bounces
    scene.cycles.volume_bounces = 0
    scene.cycles.transparent_max_bounces = _bounces
except Exception:
    pass
try:
    scene.cycles.use_denoising = False
except Exception:
    pass
try:
    scene.cycles.caustics_reflective = False
    scene.cycles.caustics_refractive = False
except Exception:
    pass
# 三视图分辨率：全阶段同一画幅
scene.render.resolution_x = 384
scene.render.resolution_y = 288
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
try:
    scene.render.film_transparent = False
except Exception:
    pass
span_xy = max(max(xs) - min(xs), max(ys) - min(ys), 1.0)
views = {
    "top": (cx, cy, cz + span * 2.6),
    "corner_fr": (cx + cd, cy - cd, h),
    "corner_fl": (cx - cd, cy - cd, h),
}
print("REVIEW_ORBIT_ENGINE", "CYCLES", "MODE", REVIEW_MODE, "views", list(views))
for name, loc in views.items():
    cam.location = loc
    direction = Vector((cx, cy, cz)) - cam.location
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    if name == "top":
        cam.data.type = "ORTHO"
        cam.data.ortho_scale = span_xy * 1.3
    else:
        cam.data.type = "PERSP"
        try:
            cam.data.lens = 35
        except Exception:
            pass
    scene.render.filepath = str(OUTS[name])
    bpy.ops.render.render(write_still=True)
    print("REVIEW_ORBIT", name, OUTS[name])
print("REVIEW_ORBIT_OK", "CYCLES")
import os
os._exit(0)
`;
  fs.writeFileSync(orbitPy, script, "utf8");
  const orbitTimeoutMs = 120_000;
  /** No stdout/stderr for this long → treat as hung (healthy orbit prints within seconds). */
  const idleHangMs = 45_000;
  const maxAttempts = 2;
  const softGlEnv = {
    ...process.env,
    LIBGL_ALWAYS_SOFTWARE: process.env.LIBGL_ALWAYS_SOFTWARE || "1",
    GALLIUM_DRIVER: process.env.GALLIUM_DRIVER || "llvmpipe",
  };

  const dropStaleStills = () => {
    for (const name of [
      "review-front.png",
      "review-rear.png",
      "review-right.png",
      ...STAGE_REVIEW_ORBIT_FILES,
    ]) {
      const p = path.join(renders, name);
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        /* ignore */
      }
    }
  };

  const runOrbitOnce = (): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      const child = spawnBlenderProcess(
        exe,
        ["--background", "--python", orbitPy],
        { cwd: caseDir, env: softGlEnv },
      );
      let err = "";
      let settled = false;
      let lastActivity = Date.now();

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer);
        clearInterval(idlePoll);
        fn();
      };

      const hardTimer = setTimeout(() => {
        finish(() => {
          killBlenderChildTree(child);
          reject(new Error(`review orbit timeout (${orbitMode})`));
        });
      }, orbitTimeoutMs);

      const idlePoll = setInterval(() => {
        if (settled) return;
        if (Date.now() - lastActivity < idleHangMs) return;
        finish(() => {
          killBlenderChildTree(child);
          reject(
            new Error(
              `review orbit hang (no output ${idleHangMs}ms, ${orbitMode})`,
            ),
          );
        });
      }, 2_000);

      const bump = () => {
        lastActivity = Date.now();
      };
      child.stdout?.on("data", bump);
      child.stderr?.on("data", (b) => {
        bump();
        err += String(b);
        if (err.length > 200_000) err = err.slice(-150_000);
      });
      child.on("error", (e) => {
        finish(() => reject(e));
      });
      child.on("close", (code) => {
        finish(() => {
          if (code === 0) resolve();
          else
            reject(
              new Error(`review orbit exit=${code}: ${err.slice(-400)}`),
            );
        });
      });
    });

  clearStaleBlenderForCase(caseDir);
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    dropStaleStills();
    try {
      await runOrbitOnce();
      lastErr = null;
      break;
    } catch (e) {
      lastErr = e;
      clearStaleBlenderForCase(caseDir);
      if (attempt >= maxAttempts) break;
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  if (lastErr) {
    const partial = outPaths.filter(
      (p) => fs.existsSync(p) && fs.statSync(p).size > 2048,
    );
    if (partial.length >= 2) {
      return {
        ok: true,
        mode: orbitMode,
        paths: partial.map((p) =>
          path.relative(caseDir, p).replace(/\\/g, "/"),
        ),
        error: `orbit partial after error: ${
          lastErr instanceof Error ? lastErr.message : String(lastErr)
        }`,
      };
    }
    return {
      ok: false,
      mode: orbitMode,
      paths: [],
      error: lastErr instanceof Error ? lastErr.message : String(lastErr),
    };
  }
  const paths = outPaths.filter(
    (p) => fs.existsSync(p) && fs.statSync(p).size > 2048,
  );
  return {
    ok: paths.length >= 3,
    mode: orbitMode,
    paths: paths.map((p) => path.relative(caseDir, p).replace(/\\/g, "/")),
    error: paths.length >= 3 ? undefined : "orbit stills missing",
  };
}

/**
 * Probe mesh names from exports/model.blend into reviews/blender-build.json.
 * Gates must read disk objects, not agent script claims.
 */
export async function writeBlenderBuildSnapshot(params: {
  caseDir: string;
  blenderExe?: string | null;
  ok: boolean;
  sculptPass?: BlenderPassId | null;
}): Promise<string[]> {
  const caseDir = path.resolve(params.caseDir);
  const blend = path.join(caseDir, "exports", "model.blend");
  const reviews = path.join(caseDir, "reviews");
  fs.mkdirSync(reviews, { recursive: true });
  if (!fs.existsSync(blend)) {
    return [];
  }
  const detected = detectBlenderExecutable(params.blenderExe);
  const exe = detected.exe;
  if (!exe) return [];

  const probePath = path.join(reviews, "_probe_objects.py");
  const outPath = path.join(reviews, "_probe_objects.json");
  const probe = `
import bpy, json
from mathutils import Vector
from pathlib import Path
out = Path(r${JSON.stringify(outPath)})
names = sorted(o.name for o in bpy.data.objects if o.type == "MESH")
pass_id = bpy.context.scene.get("SCULPT_PASS") or ""
masses = [o for o in bpy.data.objects if o.type == "MESH" and o.name.startswith("mass-")]
cad_walls = [o for o in bpy.data.objects if o.type == "MESH" and (o.name.startswith("cad-wall-") or o.name.startswith("cad-") or o.name == "floor")]
facades = [o for o in bpy.data.objects if o.type == "MESH" and o.name.startswith("facade-")]
envelope = None
template_default = False
probe_meshes = masses if masses else cad_walls
if probe_meshes:
    pts = []
    for o in probe_meshes:
        pts.extend(o.matrix_world @ Vector(c) for c in o.bound_box)
    lo = Vector((min(p[i] for p in pts) for i in range(3)))
    hi = Vector((max(p[i] for p in pts) for i in range(3)))
    size = hi - lo
    envelope = {"w": round(size.x, 3), "d": round(size.y, 3), "h": round(size.z, 3)}
    template_default = (
        abs(size.x - 32.0) < 1.6 and abs(size.y - 16.0) < 2.2 and abs(size.z - 56.0) < 2.5
    )
empty_scene = (len(masses) == 0 and len(cad_walls) == 0) or bool(bpy.context.scene.get("EMPTY_SCENE"))
boolean_cut = 0
max_mass_polys = 0
mass_island_max = 1
mass_mid_slice_min = None
for o in bpy.data.objects:
    if o.type != "MESH":
        continue
    polys = len(o.data.polygons) if o.data else 0
    if o.name.startswith("mass-"):
        max_mass_polys = max(max_mass_polys, polys)
        # Connected-component islands (ignore tiny scrap islands from Boolean dust).
        try:
            import bmesh
            bm = bmesh.new()
            bm.from_mesh(o.data)
            bm.verts.ensure_lookup_table()
            total_v = max(len(bm.verts), 1)
            min_island_verts = max(8, int(total_v * 0.02))
            seen = set()
            islands = 0
            for v in bm.verts:
                if v.index in seen:
                    continue
                stack = [v]
                seen.add(v.index)
                size = 1
                while stack:
                    cur = stack.pop()
                    for e in cur.link_edges:
                        ov = e.other_vert(cur)
                        if ov.index not in seen:
                            seen.add(ov.index)
                            stack.append(ov)
                            size += 1
                if size >= min_island_verts:
                    islands += 1
            bm.free()
            mass_island_max = max(mass_island_max, max(islands, 1))
        except Exception:
            pass
        # Mid-height XY extent (thin-core proxy; architecture-agnostic).
        try:
            pts = [o.matrix_world @ Vector(c) for c in o.bound_box]
            z0 = min(p.z for p in pts)
            z1 = max(p.z for p in pts)
            zm = 0.5 * (z0 + z1)
            band = max((z1 - z0) * 0.06, 0.25)
            xs, ys = [], []
            for v in o.data.vertices:
                p = o.matrix_world @ v.co
                if abs(p.z - zm) <= band:
                    xs.append(p.x)
                    ys.append(p.y)
            if len(xs) >= 4:
                ext = min(max(xs) - min(xs), max(ys) - min(ys))
                mass_mid_slice_min = ext if mass_mid_slice_min is None else min(mass_mid_slice_min, ext)
        except Exception:
            pass
    keys = ("structural_boolean_applied", "entry_host_verified_boolean", "entry_host_verified_boolean_v3")
    if any(o.get(k) for k in keys):
        boolean_cut += 1
    elif o.name.startswith("mass-") and polys > 12:
        # Applied Boolean / displace craft usually leaves more than a 6-face box.
        boolean_cut += 1
    for mod in o.modifiers:
        if mod.type == "BOOLEAN" and getattr(mod, "operation", "") == "DIFFERENCE":
            boolean_cut += 1
            break
material_hung = []
# Maps may hang on facade-* shells OR mass-* hosts (prefer not inventing wallpaper plates).
for o in list(facades) + list(masses):
    for slot in o.material_slots:
        mat = slot.material
        if not mat or not mat.use_nodes or not mat.node_tree:
            continue
        for n in mat.node_tree.nodes:
            if n.type == "TEX_IMAGE" and n.image is not None:
                material_hung.append(o.name)
                break
        if o.name in material_hung:
            break
out.write_text(
    json.dumps(
        {
            "objectNames": names,
            "sculptPass": pass_id,
            "envelope": envelope,
            "templateDefaultEnvelope": template_default,
            "emptyScene": empty_scene,
            "booleanCutCount": boolean_cut,
            "maxMassPolygons": max_mass_polys,
            "massIslandMax": mass_island_max,
            "massMidSliceMin": mass_mid_slice_min,
            "facadeCount": len(facades),
            "materialHung": material_hung,
        },
        ensure_ascii=False,
    ),
    encoding="utf-8",
)
print("PROBE_OK", len(names), "empty", empty_scene, "bool", boolean_cut, "facades", len(facades), "hung", len(material_hung), "islands", mass_island_max)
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
        reject(new Error("probe timeout"));
      }, 60_000);
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`probe exit ${code}`));
      });
    });
  } catch {
    return readBlenderObjectNames(caseDir);
  }

  let names: string[] = [];
  let scenePass: string | null = null;
  let envelope: { w: number; d: number; h: number } | null = null;
  let templateDefaultEnvelope = false;
  let booleanCutCount = 0;
  let maxMassPolygons = 0;
  let massIslandMax = 1;
  let massMidSliceMin: number | null = null;
  let facadeCount = 0;
  let materialHung: string[] = [];
  let emptyScene = false;
  try {
    const raw = JSON.parse(fs.readFileSync(outPath, "utf8")) as {
      objectNames?: string[];
      sculptPass?: string;
      envelope?: { w?: number; d?: number; h?: number } | null;
      templateDefaultEnvelope?: boolean;
      emptyScene?: boolean;
      booleanCutCount?: number;
      maxMassPolygons?: number;
      massIslandMax?: number;
      massMidSliceMin?: number | null;
      facadeCount?: number;
      materialHung?: string[];
    };
    names = Array.isArray(raw.objectNames) ? raw.objectNames.map(String) : [];
    scenePass = raw.sculptPass ? String(raw.sculptPass) : null;
    if (raw.envelope && typeof raw.envelope === "object") {
      envelope = {
        w: Number(raw.envelope.w) || 0,
        d: Number(raw.envelope.d) || 0,
        h: Number(raw.envelope.h) || 0,
      };
    }
    templateDefaultEnvelope = Boolean(raw.templateDefaultEnvelope);
    emptyScene =
      Boolean(raw.emptyScene) ||
      !names.some((n) => /mass-podium|mass-tower|mass-main/i.test(n));
    booleanCutCount = Number(raw.booleanCutCount) || 0;
    maxMassPolygons = Number(raw.maxMassPolygons) || 0;
    massIslandMax = Math.max(1, Number(raw.massIslandMax) || 1);
    massMidSliceMin =
      raw.massMidSliceMin == null || Number.isNaN(Number(raw.massMidSliceMin))
        ? null
        : Number(raw.massMidSliceMin);
    facadeCount = Number(raw.facadeCount) || 0;
    materialHung = Array.isArray(raw.materialHung)
      ? raw.materialHung.map(String)
      : [];
  } catch {
    names = [];
    emptyScene = true;
  }

  const claimed =
    params.sculptPass ||
    (scenePass
      ? parseBlenderSculptPass(`SCULPT_PASS='${scenePass}'`)
      : null);
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const doc = {
    schema: "img2thingjs.blender-build.v1",
    ok: params.ok,
    workflow: "img2blender",
    glb: "exports/model.glb",
    blend: "exports/model.blend",
    sculptPass: claimed,
    objectNames: names,
    envelope,
    templateDefaultEnvelope,
    emptyScene,
    booleanCutCount,
    maxMassPolygons,
    massIslandMax,
    massMidSliceMin,
    facadeCount,
    materialHung,
    objectCount: names.length,
    updatedAt: now,
    note: "img2blender probe: names + void craft / integrity / facade / material",
  };
  fs.writeFileSync(
    path.join(reviews, "blender-build.json"),
    `${JSON.stringify(doc, null, 2)}\n`,
    "utf8",
  );
  try {
    fs.unlinkSync(probePath);
    fs.unlinkSync(outPath);
  } catch {
    /* ignore */
  }
  return names;
}

export function blenderPreviewRelUrl(
  userId: string,
  caseName: string,
  opts?: { mode?: "still" | "glb" },
): string {
  // 图生未完成：阶段截图；CAD 完成态用 mode=glb 直接看模型。
  const mode = opts?.mode === "glb" ? "glb" : "still";
  return `/img2-editor/case/${encodeURIComponent(userId)}/${encodeURIComponent(caseName)}/preview-glb.html?mode=${mode}`;
}

/** Refresh case preview-glb.html from templates (adds Export GLB etc. for old cases). */
export function syncBlenderPreviewHtml(caseDir: string): void {
  const root = path.resolve(caseDir);
  const tmpl = path.resolve(root, "..", "..", "..", "templates", "blender", "preview-glb.html");
  const dest = path.join(root, "preview-glb.html");
  if (!fs.existsSync(tmpl)) return;
  try {
    fs.copyFileSync(tmpl, dest);
  } catch {
    /* ignore */
  }
}

export function seedBlenderCaseScaffold(caseDir: string): void {
  const root = path.resolve(caseDir);
  fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(root, "exports"), { recursive: true });
  fs.mkdirSync(path.join(root, "reviews"), { recursive: true });
  writeModelingBackendToDir(root, "blender");
  syncBlenderPreviewHtml(root);
}

export const BLENDER_PASS_ORDER = [
  "blockout",
  "structural-pass",
  "form-refinement",
  "material-pass",
] as const;

export type BlenderPassId = (typeof BLENDER_PASS_ORDER)[number];

export function isBlenderScriptPath(rel: string): boolean {
  const n = rel.replace(/\\/g, "/");
  return (
    n === "scripts/build_scene.py" ||
    n.endsWith("/scripts/build_scene.py") ||
    n === "build_scene.py"
  );
}

export function parseBlenderSculptPass(script: string): BlenderPassId | null {
  // Use LAST assignment: agents often keep early SCULPT_PASS='structural-pass'
  // then append material-pass; first-match would skip material gates.
  const re = /\bSCULPT_PASS\s*=\s*['"]([^'"]+)['"]/g;
  let raw: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(script)) !== null) {
    raw = m[1];
  }
  if (!raw) return null;
  const norm = raw.trim().toLowerCase();
  if (norm === "blockout") return "blockout";
  if (norm === "structural-pass" || norm === "structural") return "structural-pass";
  if (norm === "form-refinement" || norm === "form") return "form-refinement";
  if (norm === "material-pass" || norm === "material") return "material-pass";
  // Equipment-mode aliases (主体/中部/细部) → same internal pass ids
  const aliased = normalizeEquipmentSculptPassAlias(norm);
  if (aliased) return aliased;
  return null;
}

/** Localized Blender renames Principled BSDF — never look up by English display name. */
export function scriptUsesPrincipledBsdfByName(script: string): boolean {
  return (
    /nodes\s*(?:\.get\s*\(\s*|\[\s*)['"]Principled BSDF['"]/i.test(script) ||
    /nodes\s*\.get\s*\(\s*['"]原理化\s*BSDF['"]/i.test(script) ||
    /nodes\s*\.get\s*\(\s*['"][^'"]*Principled[^'"]*['"]/i.test(script)
  );
}

export type ForeshorteningStepHit = {
  stepped: boolean;
  /** height | footprint | both | clone-row */
  kind?: "height" | "footprint" | "both" | "clone-row";
  names: string[];
  heights: number[];
  footprints?: number[];
  reason: string;
};

function evalSimpleScriptExpr(
  expr: string,
  vars: Record<string, number>,
): number | null {
  const raw = String(expr || "").trim();
  if (!raw) return null;
  if (/^[-\d.]+$/.test(raw)) return Number(raw);
  // Safe-ish: only H/P/W/D/EAVE + digits and + - * / ( )
  if (!/^[A-Za-z_][A-Za-z0-9_]*$|^[-\d.\s+\-*/()HPhwdWDeaveEAVE_]+$/.test(raw)) {
    // allow expressions with known vars
  }
  if (!/^[0-9A-Za-z_\s+\-*/().]+$/.test(raw)) return null;
  let s = raw;
  for (const [k, v] of Object.entries(vars)) {
    s = s.replace(new RegExp(`\\b${k}\\b`, "g"), String(v));
  }
  if (/[A-Za-z_]/.test(s)) return null;
  try {
    // eslint-disable-next-line no-new-func
    const n = Function(`"use strict"; return (${s});`)();
    return typeof n === "number" && Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

function parseScriptNumericVars(script: string): Record<string, number> {
  const vars: Record<string, number> = {};
  const re = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([-\d.]+)\s*(?:#.*)?$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(script)) !== null) {
    vars[m[1]] = Number(m[2]);
  }
  // W, D, H = 32.0, 24.0, 39.0
  const multi =
    /^\s*([A-Za-z_][\w]*)\s*,\s*([A-Za-z_][\w]*)\s*,\s*([A-Za-z_][\w]*)\s*=\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*$/gm;
  while ((m = multi.exec(script)) !== null) {
    vars[m[1]] = Number(m[4]);
    vars[m[2]] = Number(m[5]);
    vars[m[3]] = Number(m[6]);
  }
  return vars;
}

/**
 * Detect perspective foreshortening traps on peer mass-tower*:
 * 1) unequal H (假台阶高度)
 * 2) drastically shrunk W×D for "farther" peers (假细条远楼)
 * Escape: STEP_HEIGHTS=True / STEP_FOOTPRINT=True / # stepped-heights-ok / # peer-scale-ok
 */
export function detectForeshorteningSteppedMassHeights(
  script: string,
): ForeshorteningStepHit {
  const empty: ForeshorteningStepHit = {
    stepped: false,
    names: [],
    heights: [],
    reason: "",
  };
  const allowHeight =
    /STEP_HEIGHTS\s*=\s*True|#\s*stepped-heights-ok|stepped-heights\s*:\s*evidence/i.test(
      script,
    );
  const allowFootprint =
    /STEP_FOOTPRINT\s*=\s*True|#\s*peer-scale-ok|peer-scale\s*:\s*evidence|STEP_SCALE\s*=\s*True/i.test(
      script,
    );
  const allowCloneRow =
    /CLONE_ROW\s*=\s*True|#\s*clone-row-ok|identical-campus\s*:\s*evidence/i.test(
      script,
    );

  type Tower = {
    name: string;
    x: number;
    y: number;
    w: number;
    d: number;
    h: number;
  };
  const towers: Tower[] = [];
  const vars = parseScriptNumericVars(script);

  const isPeerTower = (name: string) => {
    if (
      /parapet|column|core|eave|rim|canopy|fin|mullion|joint|cutter|tool/i.test(
        name,
      )
    ) {
      return false;
    }
    return /mass-(?:tower|hall|main)\b|mass-tower|mass-hall/i.test(name);
  };

  const push = (
    name: string,
    x: number,
    y: number,
    w: number,
    d: number,
    h: number,
  ) => {
    if (!isPeerTower(name)) return;
    if (![x, y, w, d, h].every((n) => Number.isFinite(n))) return;
    if (h < 2 || w < 1 || d < 1) return;
    towers.push({ name, x, y, w, d, h });
  };

  // box('name', (x,y,zExpr), (w,d,hExpr) …  (optional % i after name; z/h may be expr)
  const reLocSize =
    /box\s*\(\s*['"]([^'"]+)['"](?:\s*%\s*\w+)?\s*,\s*\(\s*([^,()]+)\s*,\s*([^,()]+)\s*,\s*((?:\([^()]*\)|[^,)])+?)\s*\)\s*,\s*\(\s*([^,()]+)\s*,\s*([^,()]+)\s*,\s*((?:\([^()]*\)|[^,)])+?)\s*\)/gi;
  let m: RegExpExecArray | null;
  while ((m = reLocSize.exec(script)) !== null) {
    const x = evalSimpleScriptExpr(m[2], vars);
    const y = evalSimpleScriptExpr(m[3], vars);
    const w = evalSimpleScriptExpr(m[5], vars);
    const d = evalSimpleScriptExpr(m[6], vars);
    const h = evalSimpleScriptExpr(m[7], vars);
    if (x == null || y == null || w == null || d == null || h == null) continue;
    push(m[1], x, y, w, d, h);
  }

  // box('name', x, y, w, d, h[, z]) — skip if 2nd arg starts with '(' (tuple form)
  const reFlat =
    /box\s*\(\s*['"]([^'"]+)['"](?:\s*%\s*\w+)?\s*,\s*(?!\()([^,]+?)\s*,\s*([^,]+?)\s*,\s*([^,]+?)\s*,\s*([^,]+?)\s*,\s*([^,\)]+)/gi;
  while ((m = reFlat.exec(script)) !== null) {
    const x = evalSimpleScriptExpr(m[2], vars);
    const y = evalSimpleScriptExpr(m[3], vars);
    const w = evalSimpleScriptExpr(m[4], vars);
    const d = evalSimpleScriptExpr(m[5], vars);
    const h = evalSimpleScriptExpr(m[6], vars);
    if (x == null || y == null || w == null || d == null || h == null) continue;
    push(m[1], x, y, w, d, h);
  }

  // for i,(x,y) in enumerate(((0,0),(12,27),...)): box(... W,D,H ...) — clone row without expanded names
  const loopCloneHeuristic =
    !allowCloneRow &&
    /for\s+.+\bin\s+enumerate\s*\(\s*\(\(/i.test(script) &&
    /W\s*,\s*D\s*,\s*H\s*=/.test(script) &&
    /box\s*\(\s*['"]mass-tower/i.test(script) &&
    (script.match(/\(\s*[-\d.]+\s*,\s*[-\d.]+\s*\)/g) || []).length >= 3;
  if (loopCloneHeuristic) {
    return {
      stepped: true,
      kind: "clone-row",
      names: ["mass-tower-* (for-enumerate clone)"],
      heights: [vars.H || 0],
      footprints: vars.W && vars.D ? [vars.W * vars.D] : [],
      reason:
        `同尺寸 for-enumerate 克隆排屋（共用 W,D,H=${vars.W},${vars.D},${vars.H}）。` +
        `透视消解≠复制 N 栋孤立盒装远近：先按参考还原连续/转角整体轮廓（可一体或贴边分段），同檐口同尺度是约束不是克隆模板。` +
        `真·相同多栋园区才 CLONE_ROW=True 或 # clone-row-ok。`,
    };
  }

  const byName = new Map<string, Tower>();
  for (const t of towers) byName.set(t.name, t);
  const uniq = [...byName.values()];
  if (uniq.length < 2) return empty;

  const xs = uniq.map((t) => t.x);
  const ys = uniq.map((t) => t.y);
  const spanX = Math.max(...xs) - Math.min(...xs);
  const spanY = Math.max(...ys) - Math.min(...ys);
  const sorted = [...uniq].sort((a, b) =>
    spanX >= spanY ? a.x - b.x : a.y - b.y,
  );
  const names = sorted.map((t) => t.name);
  const hs = sorted.map((t) => t.h);
  const areas = sorted.map((t) => t.w * t.d);
  const ws = sorted.map((t) => Math.max(t.w, t.d));

  let heightBad = false;
  let footprintBad = false;
  const reasons: string[] = [];

  if (!allowHeight) {
    const maxH = Math.max(...hs);
    const minH = Math.min(...hs);
    const spread = maxH > 0 ? (maxH - minH) / maxH : 0;
    let monoDown = true;
    let monoUp = true;
    for (let i = 1; i < hs.length; i++) {
      if (hs[i]! > hs[i - 1]! + maxH * 0.02) monoDown = false;
      if (hs[i]! < hs[i - 1]! - maxH * 0.02) monoUp = false;
    }
    const steppedAlong = (monoDown || monoUp) && spread >= 0.18;
    if (steppedAlong || spread >= 0.28) {
      heightBad = true;
      reasons.push(
        `高度递差（${names.map((n, i) => `${n}=${hs[i]}`).join(", ")}）。街景近大远小≠真实檐口差：须同檐口等高。真退台才 STEP_HEIGHTS=True。`,
      );
    }
  }

  if (!allowFootprint) {
    const maxA = Math.max(...areas);
    const minA = Math.min(...areas);
    const maxW = Math.max(...ws);
    const minW = Math.min(...ws);
    const areaRatio = minA > 0 ? maxA / minA : 99;
    const widthRatio = minW > 0 ? maxW / minW : 99;
    // Peer office bars: don't shrink "far" towers into sticks because the photo looks smaller.
    if (areaRatio >= 3.0 || widthRatio >= 2.2) {
      footprintBad = true;
      reasons.push(
        `平面尺度透视缩水（${names
          .map((n, i) => `${n}=${sorted[i]!.w}×${sorted[i]!.d}`)
          .join(", ")}，面积比≈${areaRatio.toFixed(1)}）。远处显得小≠真实更窄更薄：同排楼段 W/D 应接近，只用 position 表达远近。真有细连廊/辅楼才 STEP_FOOTPRINT=True 或 # peer-scale-ok。`,
      );
    }
  }

  // Over-correction trap: ≥3 identical freestanding clones on a diagonal
  // (passes equal-H/W gates but ignores continuous/corner topology).
  let cloneRowBad = false;
  if (!allowCloneRow && uniq.length >= 3) {
    const ref = sorted[0]!;
    const sameSize = sorted.every(
      (t) =>
        Math.abs(t.w - ref.w) / Math.max(ref.w, 1) <= 0.04 &&
        Math.abs(t.d - ref.d) / Math.max(ref.d, 1) <= 0.04 &&
        Math.abs(t.h - ref.h) / Math.max(ref.h, 1) <= 0.04,
    );
    const minHalf = 0.55 * Math.max(ref.w, ref.d);
    let separated = true;
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const dx = sorted[i]!.x - sorted[j]!.x;
        const dy = sorted[i]!.y - sorted[j]!.y;
        if (Math.hypot(dx, dy) < minHalf) separated = false;
      }
    }
    const diagonal =
      spanX >= 0.35 * Math.max(ref.w, 1) && spanY >= 0.35 * Math.max(ref.d, 1);
    const loopClone =
      /for\s+\w+.*,\s*\([^)]+\)\s+in\s+enumerate\s*\(/i.test(script) &&
      /mass-tower/i.test(script) &&
      /W\s*,\s*D\s*,\s*H\s*=/.test(script);
    if (sameSize && separated && (diagonal || loopClone)) {
      cloneRowBad = true;
      reasons.push(
        `同尺寸对角线/循环克隆排屋（${names.join(", ")}，均≈${ref.w}×${ref.d}×${ref.h}）。` +
          `透视消解≠复制 N 栋孤立盒装远近：先按参考还原连续/转角整体轮廓（可一体或贴边分段），同檐口同尺度是约束不是克隆模板。` +
          `真·相同多栋园区才 CLONE_ROW=True 或 # clone-row-ok。`,
      );
    }
  }

  if (!heightBad && !footprintBad && !cloneRowBad) return empty;
  const kind: ForeshorteningStepHit["kind"] = cloneRowBad
    ? "clone-row"
    : heightBad && footprintBad
      ? "both"
      : heightBad
        ? "height"
        : "footprint";
  return {
    stepped: true,
    kind,
    names,
    heights: hs,
    footprints: areas,
    reason: reasons.join(" "),
  };
}

/**
 * Side geometry: follow evidence. Hard-fail (1) inventing deep fake recesses on
 * a declared-solid flank, or (2) ignoring an evidence elevation as "unseen".
 */
export function detectWeakSideOpenings(params: {
  script: string;
  evidenceElevations: string[];
  envelopeD?: number | null;
}): { weak: boolean; reason: string; softTip: string } {
  const elevs = params.evidenceElevations.map((e) => e.toLowerCase());
  const needLeft = elevs.includes("left");
  const needRight = elevs.includes("right");
  if (!needLeft && !needRight) {
    return { weak: false, reason: "", softTip: "" };
  }
  const script = params.script;
  const d = Number(params.envelopeD ?? NaN);
  const deepThreshold =
    Number.isFinite(d) && d > 0 ? Math.max(4.5, d * 0.4) : 5.0;
  const softTip =
    "软提示·侧面：有 left/right 证据就必须按该图做几何+贴图；图上平墙可平、有窗才挖窗——禁止写 unseen 直接留光墙，也禁止无凹硬挖。";

  const ignored: string[] = [];
  if (
    needRight &&
    /unseen right|right wall stays solid|right.*stays solid|omit right|no right openings|右侧无图|右侧实墙不|右墙不挖|右立面不/i.test(
      script,
    )
  ) {
    ignored.push("right");
  }
  if (
    needLeft &&
    /unseen left|left wall stays solid|left.*stays solid|omit left|no left openings|左侧无图|左侧实墙不|左墙不挖|左立面不/i.test(
      script,
    )
  ) {
    ignored.push("left");
  }
  if (ignored.length) {
    return {
      weak: true,
      reason: `有 ${ignored.join("+")} 证据图却被脚本当成 unseen/不挖（${ignored.join(",")}）。侧立面必须按该向证据处理：有窗挖窗并画贴图，平墙可留平但不能无视证据留纯光墙交差。`,
      softTip,
    };
  }

  const claimedSolidFlank =
    /narrow side|most of each flank remains solid|flank remains solid|端墙实墙|侧面大面实墙/i.test(
      script,
    );
  const dims: number[] = [];
  for (const line of script.split(/\r?\n/)) {
    if (
      !/(?:cut|recess)\s*\(/i.test(line) ||
      !/(?:left|right).*(?:window|band|glazing|opening|bay)|side\s*\+\s*['\"]-?window/i.test(
        line,
      )
    ) {
      continue;
    }
    const tuples = [
      ...line.matchAll(/\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/g),
    ];
    const last = tuples[tuples.length - 1];
    if (!last) continue;
    const sx = Math.abs(Number(last[1]));
    const sy = Math.abs(Number(last[2]));
    if (Number.isFinite(sx) && Number.isFinite(sy)) {
      dims.push(Math.max(sy, Math.min(sx, sy)));
    }
  }
  const maxAlong = dims.length ? Math.max(...dims) : 0;
  const inventedDeep =
    claimedSolidFlank && maxAlong >= deepThreshold && dims.length >= 3;
  if (inventedDeep) {
    return {
      weak: true,
      reason:
        "侧面自相矛盾：注释写实墙/窄窗，却挖了很深的侧向大洞。按证据图来：无凹不硬挖。",
      softTip,
    };
  }
  return { weak: false, reason: "", softTip };
}

/** Per-face paint branch body for face == 'left'|'right'|… */
function paintFaceBranch(paint: string, side: string): string {
  const re = new RegExp(
    `(?:elif|if)\\s+face\\s*==\\s*['\"]${side}['\"]\\s*:([\\s\\S]*?)(?=\\n\\s*(?:elif|else\\b|if\\s+face\\s*==)|\\ndef\\s+|\\nfor\\s+face|\\nim\\.save)`,
    "i",
  );
  const m = paint.match(re);
  return m?.[1] || "";
}

/**
 * Hard gate: chaotic / conflicting facade UV writers.
 * Symptoms: stretched grids, roof eating wall maps, tower/podium seams jump.
 */
export function detectChaoticFacadeUv(params: {
  scriptContent: string;
}): { weak: boolean; reason: string } {
  const content = params.scriptContent || "";
  if (!/\.uv\s*=|uv\.data\[|apply_facade_world_uv/i.test(content)) {
    return { weak: false, reason: "" };
  }
  // Prefer shared helper — OK.
  if (
    /apply_facade_world_uv\s*\(/i.test(content) &&
    /main_mass_world_bounds\s*\(/i.test(content)
  ) {
    return { weak: false, reason: "" };
  }

  const uvAssignCount = (content.match(/\.uv\s*=/g) || []).length;
  // Per-mass local AABB UV loop (old unstick / agent pattern) → each box own 0..1.
  const perMassLocal =
    /for\s+\w+\s+in\s+[^\n]*mass-/i.test(content) &&
    /min\(\s*\([^)]*\.x/i.test(content) &&
    /span_z|max_z\s*-\s*min_z|_span_z/i.test(content) &&
    !/main_mass_world_bounds|shared.*bounds|world.*envelope|外包络/i.test(
      content,
    );
  if (perMassLocal && !/apply_facade_world_uv/i.test(content)) {
    return {
      weak: true,
      reason:
        "材质UV混乱：对每个 mass-* 单独算局部 AABB 再投影（塔/裙各自 0..1），窗格会对不齐、拉伸乱跳。" +
        "正确：geom_ops.main_mass_world_bounds + apply_facade_world_uv（主楼共用世界外包络 UV）；附属体素色/专图。",
    };
  }

  // Multiple ad-hoc UV formulas (e.g. p.z/27 vs p.z/6.2) = chaotic seams.
  const magicH = content.match(
    /(?:p|v)\.z\s*\/\s*\(?\s*[\d.]+|\.z\s*\/\s*\([^)]*(?:podium|tower|if)/gi,
  );
  const magicW = content.match(
    /(?:p|v)\.(?:x|y)\s*\/\s*[\d.]{1,4}(?:\s*\+|\)|,)/gi,
  );
  if (
    (magicH && magicH.length >= 2) ||
    (magicW && magicW.length >= 3 && uvAssignCount >= 2)
  ) {
    return {
      weak: true,
      reason:
        "材质UV混乱：脚本里多套硬编码除数/分支投影（如 podium 用 z/6.2、塔用 z/27）。" +
        "须统一世界外包络 UV（geom_ops.apply_facade_world_uv），禁止多套互相打架的公式。",
    };
  }

  // Two+ separate UV write regions without world helper.
  const regions = content.split(/SCULPT_PASS\s*=\s*['"]material-pass['"]/i);
  const uvRegions = regions.filter((r) => /\.uv\s*=|uv\.data\[/i.test(r));
  if (uvRegions.length >= 2 && !/apply_facade_world_uv/i.test(content)) {
    return {
      weak: true,
      reason:
        "材质UV混乱：material-pass 内多段各自写 UV。删重复段，只留一套世界 UV 挂图。",
    };
  }

  return { weak: false, reason: "" };
}

/**
 * Hard gate: annex masses (hall/wing/canopy) must not share one hardcoded
 * full-building world UV with the main tower/podium facade maps.
 * Symptom: podium/hall looks "乱贴" — windows stretched from the whole-elevation map.
 */
export function detectSharedGlobalFacadeUv(params: {
  scriptContent: string;
}): { weak: boolean; reason: string } {
  const content = params.scriptContent || "";
  if (!/\.uv\s*=|uv\.data\[/i.test(content)) {
    return { weak: false, reason: "" };
  }
  const hasAnnexMass =
    /mass-[a-z0-9_-]*(?:hall|wing|canopy|annex|garage)/i.test(content) ||
    /['\"]mass-podium-[^'\"]*(?:hall|wing|canopy|annex)/i.test(content);
  if (!hasAnnexMass) return { weak: false, reason: "" };

  const globalHardcode =
    (/\(\s*p\.x\s*[+\-]\s*[\d.]+\s*\)\s*\/\s*[\d.]+/i.test(content) ||
      /\(\s*v\.x\s*[+\-]\s*[\d.]+\s*\)\s*\/\s*[\d.]+/i.test(content)) &&
    (/(?:p|v)\.z\s*\/\s*[\d.]+/i.test(content) ||
      /uv\.data\[[^\]]+\]\.uv\s*=\s*\([^)]*\/\s*[\d.]+/i.test(content));
  if (!globalHardcode) return { weak: false, reason: "" };

  const massLoop =
    /startswith\s*\(\s*['\"]mass-/i.test(content) ||
    /for\s+obj\s+in[\s\S]{0,260}mass-/i.test(content) ||
    /for\s+obj\s+in\s*\(\s*(?:tower|podium)/i.test(content);
  if (!massLoop) return { weak: false, reason: "" };

  const perObjectUv =
    /bound_box|bb_min|bb_max|obj_min|obj_max|per[_-]?mass|local[_-]?uv|mass[_-]?aabb|dimensions\s*\.|obj\.dimensions/i.test(
      content,
    );

  // Annex must branch away: glass / plain / continue / dedicated mat — not the shared UV loop alone.
  const annexSeparated =
    /(?:hall|wing|canopy|annex).{0,160}(?:continue|glass|hall_mat|plain_mat|plain|skip|素色|玻璃)/i.test(
      content,
    ) ||
    /(?:hall|wing|canopy|annex).{0,40}in\s+(?:obj\.)?name/i.test(content);

  if (perObjectUv || annexSeparated) {
    return { weak: false, reason: "" };
  }

  return {
    weak: true,
    reason:
      "材质UV乱套：hall/wing/canopy 等附属体与主楼共用整楼硬编码 UV（如 (p.x+…)/W、p.z/H）。" +
      "正确：①共面主楼(tower+主 podium)可用世界 UV+整楼 facade 图；" +
      "②附属体须单独玻璃/素色材质，或按自身 AABB 局部 UV+专图。禁止一张立面图硬套所有 mass-*。",
  };
}

/** True when script has a positional load_image_mat(bpy, ...) or images.load + BSDF hang. */
export function scriptHasValidMaterialHang(scriptContent: string): boolean {
  const content = scriptContent || "";
  if (/load_image_mat\s*\(\s*bpy\s*,/i.test(content)) return true;
  if (
    /images\.load\s*\(/i.test(content) &&
    /BSDF_PRINCIPLED|ShaderNodeTexImage|TEX_IMAGE/i.test(content)
  ) {
    return true;
  }
  return false;
}

/**
 * Material hang antipatterns that keep CLI failing while force-nudge stacks more
 * material-pass blocks (grey mesh forever). Also flags missing hang when assets exist.
 */
export function detectBrokenMaterialHang(params: {
  scriptContent: string;
  /** When set with assets≥2, missing hang counts as broken (generic grey-mesh cure). */
  assetPngCount?: number;
}): { bad: boolean; reason: string } {
  const content = params.scriptContent || "";
  const assets = params.assetPngCount ?? 0;

  if (/SCULPT_PASS\s*=\s*['"]material-pass['"]/i.test(content)) {
    const passCount = (
      content.match(/SCULPT_PASS\s*=\s*['"]material-pass['"]/gi) || []
    ).length;
    if (passCount >= 3) {
      return {
        bad: true,
        reason:
          `material-pass 声明重复 ${passCount} 次：禁止叠写多段挂图；删到只留一段。` +
          "正确：geom_ops.load_image_mat(bpy, 'paint-front', path, (0.45,0.45,0.48,1))。",
      };
    }
    const kwargsHack =
      /inspect\.signature/i.test(content) &&
      /load_image_mat/i.test(content) &&
      /\*\*\s*kwargs/i.test(content);
    if (kwargsHack) {
      return {
        bad: true,
        reason:
          "禁止用 inspect.signature + **kwargs 调 load_image_mat（会漏 bpy/fallback_rgba → CLI TypeError，预览永远灰）。" +
          "正确：geom_ops.load_image_mat(bpy, name, path, (0.45,0.45,0.48,1))；或 n.type=='BSDF_PRINCIPLED' + images.load。",
      };
    }
    if (
      /load_image_mat\s*\(\s*(?:\*\*|name\s*=|mat_name\s*=|image_path\s*=)/i.test(
        content,
      )
    ) {
      return {
        bad: true,
        reason:
          "load_image_mat 签名错误：须 positional (bpy, name, image_path, fallback_rgba)。",
      };
    }
  }

  // Generic: assets ready but script never hung Image Texture (hung=0 forever).
  if (assets >= 2 && !scriptHasValidMaterialHang(content)) {
    return {
      bad: true,
      reason:
        "assets 已有贴图但脚本无有效挂图（缺 load_image_mat(bpy,...)）。须机械写入标准 material-pass 挂到 mass-*，并删末尾 Cycles/render。",
    };
  }

  return { bad: false, reason: "" };
}

/**
 * Whether unstick should mechanically inject/repair material hang (generic).
 */
export function scriptNeedsMechanicalMaterialHang(params: {
  scriptContent: string;
  assetPngCount: number;
  materialHungCount?: number;
}): { needed: boolean; reason: string } {
  const assets = params.assetPngCount ?? 0;
  if (assets < 2) return { needed: false, reason: "" };
  const broken = detectBrokenMaterialHang({
    scriptContent: params.scriptContent,
    assetPngCount: assets,
  });
  if (broken.bad) return { needed: true, reason: broken.reason };
  const hung = params.materialHungCount ?? 0;
  if (
    hung < 1 &&
    /cycles\.samples|render\.engine\s*=\s*['"]CYCLES['"]|bpy\.ops\.render\.render/i.test(
      params.scriptContent || "",
    )
  ) {
    return {
      needed: true,
      reason:
        "材质 hung=0 且脚本含 Cycles/render：删渲染段并确保 load_image_mat 挂到 mass-*。",
    };
  }
  return { needed: false, reason: "" };
}

/**
 * Hall/canopy/wing exist but material-pass only hangs maps on tower/podium
 * → annex stays blockout-neutral grey → reads as "乱贴".
 */
export function detectAnnexMaterialSkipped(params: {
  scriptContent: string;
}): { weak: boolean; reason: string } {
  const content = params.scriptContent || "";
  if (!/SCULPT_PASS\s*=\s*['\"]material-pass['\"]/i.test(content)) {
    return { weak: false, reason: "" };
  }
  const hasAnnex =
    /['\"]mass-[^'\"]*(?:hall|wing|canopy|annex)/i.test(content) ||
    /box\s*\(\s*['\"]mass-[^'\"]*(?:hall|canopy|wing|annex)/i.test(content);
  if (!hasAnnex) return { weak: false, reason: "" };

  const annexGotMat =
    /(?:hall|wing|canopy|annex).{0,200}(?:glass|plain_mat|plain|annex-|hall_mat|素色|玻璃)/i.test(
      content,
    ) ||
    /(?:glass_mat|plain_mat|annex-hall|annex-canopy).{0,160}(?:hall|canopy|wing|annex)/i.test(
      content,
    ) ||
    /if\s+['\"][^'\"]*(?:hall|canopy|wing|annex)['\"]\s+in\s+name/i.test(
      content,
    ) ||
    /(?:hall|canopy|wing|annex).{0,40}in\s+(?:obj\.)?name.{0,120}(?:append|continue)/i.test(
      content,
    );
  if (annexGotMat) return { weak: false, reason: "" };

  return {
    weak: true,
    reason:
      "材质未覆盖附属体：存在 mass-*hall/canopy/wing，但 material 未给它们单独玻璃/素色（常只 for tower,podium）。" +
      "附属体禁止继续 blockout 中性灰；玻璃廊→glass，雨棚→plain。",
  };
}

/**
 * Side paint with only a skinny vertical window stamp (e.g. window(.598,.702))
 * on an otherwise empty wall → "浮窗乱贴" on the end elevation.
 */
export function detectSparseSideFacadePaint(params: {
  paintContent: string;
  scriptContent?: string;
  /** From modeling-detail policy; default 0.18 (medium). */
  maxWindowU?: number;
}): { weak: boolean; reason: string } {
  const paint = params.paintContent || "";
  if (!paint.trim()) return { weak: false, reason: "" };
  const maxU =
    typeof params.maxWindowU === "number" && params.maxWindowU > 0
      ? params.maxWindowU
      : 0.18;
  const avgCap = Math.max(0.1, maxU - 0.03);
  const sparse: string[] = [];
  for (const side of ["left", "right"] as const) {
    const branch = paintFaceBranch(paint, side);
    if (!branch.trim()) continue;
    const spans: number[] = [];
    const winRe =
      /window\s*\(\s*([\d.]+)\s*,[^,]+,\s*([\d.]+)/gi;
    for (const m of branch.matchAll(winRe)) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (Number.isFinite(a) && Number.isFinite(b)) spans.push(Math.abs(b - a));
    }
    if (!spans.length) continue;
    // Source often has one window() inside `for row` — still a floating column.
    const stacked =
      spans.length >= 3 || /for\s+row\b|for\s+\w+\s+in\s+range\s*\(\s*1[0-9]/i.test(branch);
    const maxSpan = Math.max(...spans);
    const avgSpan = spans.reduce((s, n) => s + n, 0) / spans.length;
    if (stacked && maxSpan < maxU && avgSpan < avgCap) sparse.push(side);
  }
  if (!sparse.length) return { weak: false, reason: "" };

  const script = params.scriptContent || "";
  const dugSide =
    /left-small-window|right-small-window|side-.*window|recess\([^)]*side/i.test(
      script,
    );
  return {
    weak: true,
    reason:
      `侧立面贴图「浮窗」敷衍（${sparse.join("+")}）：window/开间 U 宽<${maxU}，灰墙上只盖一列窄窗。` +
      (dugSide
        ? "且结构已挖侧窗：要么按证据把该向窗带画满（U 带宽≥0.25），要么参考是实墙则删侧挖洞、只画实墙分缝。"
        : "按证据：实墙→整面分色分缝无浮窗；有窗→窗带铺满该向，禁止一条竖戳。"),
  };
}

export function detectWeakSidePaint(params: {
  paintContent: string;
  evidenceElevations: string[];
  assetPngs: string[];
}): { weak: boolean; reason: string } {
  const elevs = params.evidenceElevations.map((e) => e.toLowerCase());
  const need = elevs.filter((e) => e === "left" || e === "right");
  if (!need.length) return { weak: false, reason: "" };
  const paint = params.paintContent || "";
  const assets = params.assetPngs.map((a) => a.toLowerCase());
  const reallyWeak = need.filter((side) => {
    const hasAsset = assets.some(
      (a) =>
        a.includes(`facade-${side}`) ||
        a.includes(`${side}-wall`) ||
        a === `${side}.png`,
    );
    const branch = paintFaceBranch(paint, side);
    if (!branch.trim()) {
      // No face==side branch → that elevation only got default grid fill.
      return true;
    }
    const drawsDetail =
      /window|窗|glazing|band|ribbon|洞|panel|spandrel|rect\s*\(/i.test(
        branch,
      ) ||
      /fill\s*=\s*\(\s*(?:2[0-9]|3[0-9]|4[0-9]|5[0-9]|6[0-9]|7[0-9]|8[0-9]|9[0-9]|1[01][0-9]|12[0-9]|14[0-9]|15[0-9]|16[0-9]|17[0-9]|18[0-9]|19[0-9]|20[0-9])/i.test(
        branch,
      );
    if (!drawsDetail) return true;
    if (!hasAsset && !/facade-|im\.save/i.test(paint)) return true;
    return false;
  });
  if (!reallyWeak.length) return { weak: false, reason: "" };
  return {
    weak: true,
    reason: `侧立面贴图缺失/敷衍（${reallyWeak.join("+")}）：有该向证据图时 paint 必须有 face=='${reallyWeak[0]}' 分支，按图画窗洞或墙面分色分缝；禁止只铺灰格、禁止漏画 right/left。`,
  };
}

export function blenderPassAtLeast(
  current: string | null | undefined,
  need: BlenderPassId,
): boolean {
  if (!current) return false;
  const a = BLENDER_PASS_ORDER.indexOf(current as BlenderPassId);
  const b = BLENDER_PASS_ORDER.indexOf(need);
  if (a < 0 || b < 0) return false;
  return a >= b;
}

/** Blender-only likeness report (does not touch ThingJS blockout-likeness.json). */
export const BLENDER_BLOCKOUT_LIKENESS_REL = path.join(
  "reviews",
  "blender-blockout-likeness.json",
);

export type BlenderBlockoutLikeness = {
  ok: boolean;
  reasons: string[];
  fixHints: string[];
  silhouetteScore?: number;
  silhouetteIoU?: number | null;
  objectness?: number | null;
  aspectRatioDelta?: number;
  scaleDelta?: number;
  edgeOverlap?: number;
  divineVerdict?: string;
  path: string | null;
  stale: boolean;
  /** Multi-view mass gate (same as ThingJS). */
  multiViewOk?: boolean;
  multiViewIssues?: string[];
};

/**
 * Apply ThingJS-parity multi-view blockout rules onto a Blender likeness result.
 * Likeness scores captureView only — side/front photos still gate depth/massing.
 */
export function applyBlenderMultiViewBlockoutGate(params: {
  caseDir: string;
  likeness: BlenderBlockoutLikeness;
  envelope?: { w: number; d: number; h: number } | null;
  scriptContent?: string;
  /** When true, rewrite reviews/blender-blockout-likeness.json if gate flips ok. */
  persist?: boolean;
}): BlenderBlockoutLikeness {
  const caseDir = path.resolve(params.caseDir);
  const elevs = listEvidenceElevations(caseDir);
  let next: BlenderBlockoutLikeness = {
    ...params.likeness,
    reasons: [...(params.likeness.reasons || [])],
    fixHints: [...(params.likeness.fixHints || [])],
    multiViewOk: true,
    multiViewIssues: [],
  };
  if (elevs.length < 2) return next;

  const edge = Number(next.edgeOverlap ?? 1);
  const divine = String(next.divineVerdict || "");
  const obj = Number(next.objectness ?? 0);
  const aspect = Number(next.aspectRatioDelta ?? 99);
  const scale = Number((next as { scaleDelta?: number }).scaleDelta ?? 0);
  // Match score v3.2-loose: core family OK → don't re-fail on edge/Divine noise.
  const coreFamilyOk = obj >= 0.38 && aspect <= 0.72 && scale <= 0.72;
  // Soft tip only: silhouette edge/divine no longer flips hard ok / multiViewOk.
  if (
    next.ok &&
    divine === "reject" &&
    edge < 0.18 &&
    !coreFamilyOk
  ) {
    next = {
      ...next,
      fixHints: [
        `软提示（剪影不硬拦）：对齐视口 edge=${edge.toFixed(3)} 且 divine reject — 可结合多视角加厚进深，但不拦体块过关。`,
        ...next.fixHints,
      ],
    };
  }

  const scriptPath = path.join(caseDir, "scripts", "build_scene.py");
  const scriptContent =
    params.scriptContent ??
    (fs.existsSync(scriptPath) ? fs.readFileSync(scriptPath, "utf8") : "");
  const mass = assessBlockoutMultiViewMass({
    caseDirPath: caseDir,
    aabb: params.envelope
      ? {
          w: params.envelope.w,
          h: params.envelope.h,
          d: params.envelope.d,
        }
      : null,
    scriptContent,
  });
  if (!mass.ok) {
    next = {
      ...next,
      ok: false,
      multiViewOk: false,
      multiViewIssues: [
        ...(next.multiViewIssues || []),
        ...mass.issues,
      ],
      reasons: [...mass.issues, ...next.reasons],
      fixHints: [
        ...mass.fixHints.map((h) =>
          h.includes("Blender") ? h : `【Blender·多视角体块】${h}`,
        ),
        ...next.fixHints,
      ],
    };
  }

  if (params.persist && fs.existsSync(path.join(caseDir, BLENDER_BLOCKOUT_LIKENESS_REL))) {
    try {
      const full = path.join(caseDir, BLENDER_BLOCKOUT_LIKENESS_REL);
      const raw = JSON.parse(fs.readFileSync(full, "utf8")) as Record<
        string,
        unknown
      >;
      raw.ok = next.ok;
      raw.multiViewOk = next.multiViewOk;
      raw.multiViewIssues = next.multiViewIssues;
      raw.evidenceElevations = elevs;
      raw.reasons = next.reasons;
      raw.fixHints = next.fixHints;
      raw.backend = "blender";
      writeBlenderLikenessDoc(caseDir, raw);
    } catch {
      /* best-effort */
    }
  }

  return next;
}

function findImg2RootFromCaseDir(caseDir: string): string | null {
  let walk = path.resolve(caseDir);
  for (let i = 0; i < 8; i++) {
    const score = path.join(
      walk,
      "forge",
      "stage4_review",
      "score_blockout_likeness.py",
    );
    if (fs.existsSync(score)) return walk;
    const parent = path.dirname(walk);
    if (parent === walk) break;
    walk = parent;
  }
  return null;
}

function rewriteBlenderFixHints(hints: string[]): string[] {
  return hints.map((h) =>
    h
      .replace(/重新 capture blockout/gi, "重新 write_img2blender_scene（CLI 会重渲+评分）")
      .replace(/capture blockout/gi, "rewrite scripts/build_scene.py")
      .replace(/禁止 handoff。/gi, "禁止跳 structural。")
      .replace(
        /可写 reviews\/editor-handoff\.json[^。]*/gi,
        "体块剪影已过，可进 structural-pass",
      ),
  );
}

export function readBlenderBlockoutLikeness(
  caseDir: string,
  scriptMtimeMs?: number | null,
): BlenderBlockoutLikeness {
  const full = path.join(caseDir, BLENDER_BLOCKOUT_LIKENESS_REL);
  if (!fs.existsSync(full)) {
    return {
      ok: false,
      reasons: [
        "缺少 reviews/blender-blockout-likeness.json（写 blockout 后 CLI 会自动对照 reference 评分）",
      ],
      fixHints: [
        "对照 reference.png 写 mass-podium-* + mass-tower-*；EMPTY_SCENE=False；写后看 renders/cmp-blockout.png",
      ],
      path: null,
      stale: false,
    };
  }
  try {
    const report = JSON.parse(fs.readFileSync(full, "utf8")) as {
      ok?: boolean;
      reasons?: string[];
      fixHints?: string[];
      silhouetteScore?: number;
      silhouetteIoU?: number | null;
      objectness?: number | null;
      aspectRatioDelta?: number;
      scaleDelta?: number;
      edgeOverlap?: number;
      divineVerdict?: string;
    };
    const scoreMtime = fs.statSync(full).mtimeMs;
    const stale =
      scriptMtimeMs != null &&
      Number.isFinite(scriptMtimeMs) &&
      scoreMtime + 50 < scriptMtimeMs;
    if (stale) {
      return {
        ok: false,
        reasons: [
          "blender-blockout-likeness 早于 build_scene.py（改体块后须重新 CLI/评分）",
        ],
        fixHints: rewriteBlenderFixHints(
          Array.isArray(report.fixHints) ? report.fixHints.map(String) : [],
        ),
        path: BLENDER_BLOCKOUT_LIKENESS_REL.replace(/\\/g, "/"),
        stale: true,
        silhouetteScore: report.silhouetteScore,
        silhouetteIoU: report.silhouetteIoU,
        objectness: report.objectness,
        aspectRatioDelta: report.aspectRatioDelta,
        scaleDelta: report.scaleDelta,
        edgeOverlap: report.edgeOverlap,
        divineVerdict: report.divineVerdict,
      };
    }
    const reasons = Array.isArray(report.reasons)
      ? report.reasons.map(String)
      : [];
    const fixHints = rewriteBlenderFixHints(
      Array.isArray(report.fixHints) ? report.fixHints.map(String) : [],
    );
    return {
      ok: Boolean(report.ok),
      reasons: report.ok
        ? []
        : reasons.length
          ? reasons
          : ["blender-preview 对照 reference 剪影不像"],
      fixHints,
      path: BLENDER_BLOCKOUT_LIKENESS_REL.replace(/\\/g, "/"),
      stale: false,
      silhouetteScore: report.silhouetteScore,
      silhouetteIoU: report.silhouetteIoU,
      objectness: report.objectness,
      aspectRatioDelta: report.aspectRatioDelta,
      scaleDelta: report.scaleDelta,
      edgeOverlap: report.edgeOverlap,
      divineVerdict: report.divineVerdict,
    };
  } catch {
    return {
      ok: false,
      reasons: ["blender-blockout-likeness.json 无法解析"],
      fixHints: [],
      path: BLENDER_BLOCKOUT_LIKENESS_REL.replace(/\\/g, "/"),
      stale: false,
    };
  }
}

function writeBlenderLikenessDoc(
  caseDir: string,
  doc: Record<string, unknown>,
): void {
  const full = path.join(caseDir, BLENDER_BLOCKOUT_LIKENESS_REL);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
}

/** Side-by-side reference | blender-preview → renders/cmp-blockout.png */
async function writeBlenderCmpBlockout(caseDir: string): Promise<boolean> {
  const ref = path.join(caseDir, "reference.png");
  const preview = path.join(caseDir, "renders", "blender-preview.png");
  const out = path.join(caseDir, "renders", "cmp-blockout.png");
  if (!fs.existsSync(ref) || !fs.existsSync(preview)) return false;
  const py = resolvePythonBin();
  const script = `
from pathlib import Path
try:
    from PIL import Image
except ImportError:
    raise SystemExit(3)
ref = Path(r${JSON.stringify(ref)})
ren = Path(r${JSON.stringify(preview)})
out = Path(r${JSON.stringify(out)})
a = Image.open(ref).convert("RGB")
b = Image.open(ren).convert("RGB")
h = 720
def fit(im, h):
    w = max(1, int(round(im.width * (h / float(im.height)))))
    _r = getattr(getattr(Image, "Resampling", None), "BILINEAR", getattr(Image, "BILINEAR", 2))
    return im.resize((w, h), _r)
a, b = fit(a, h), fit(b, h)
canvas = Image.new("RGB", (a.width + b.width + 16, h), (24, 24, 28))
canvas.paste(a, (0, 0))
canvas.paste(b, (a.width + 16, 0))
out.parent.mkdir(parents=True, exist_ok=True)
canvas.save(out, format="PNG")
print("CMP_OK", out)
`;
  return new Promise((resolve) => {
    const child = spawn(py, ["-c", script], {
      windowsHide: true,
      env: process.env,
    });
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      resolve(false);
    }, 45_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve(code === 0 && fs.existsSync(out));
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

/**
 * Score blender-preview.png vs reference.png → reviews/blender-blockout-likeness.json.
 * Reuses ThingJS silhouette scorer but writes a Blender-only report path.
 */
export async function scoreBlenderBlockoutLikeness(params: {
  caseDir: string;
}): Promise<BlenderBlockoutLikeness> {
  const caseDir = path.resolve(params.caseDir);
  const ref = path.join(caseDir, "reference.png");
  const preview = path.join(caseDir, "renders", "blender-preview.png");
  const blockoutPng = path.join(caseDir, "renders", "blockout.png");
  const outFull = path.join(caseDir, BLENDER_BLOCKOUT_LIKENESS_REL);
  const names = readBlenderObjectNames(caseDir);
  const hasMass = names.some((n) =>
    /mass-podium|mass-tower|mass-main/i.test(n),
  );

  if (!hasMass) {
    const doc = {
      ok: false,
      backend: "blender",
      gateMode: "blender-empty",
      reasons: ["空场景 / 无 mass-*：先按 reference 写 blockout 体块"],
      fixHints: [
        "从空场景写 mass-podium-* + mass-tower-*；EMPTY_SCENE=False；对照 reference 剪影。",
      ],
      scoredAt: new Date().toISOString(),
      hint: "空场景不过 likeness。",
    };
    writeBlenderLikenessDoc(caseDir, doc);
    return readBlenderBlockoutLikeness(caseDir);
  }

  if (!fs.existsSync(ref)) {
    const doc = {
      ok: false,
      backend: "blender",
      reasons: ["缺少 reference.png"],
      fixHints: ["上传参考图后再写 blockout"],
      scoredAt: new Date().toISOString(),
    };
    writeBlenderLikenessDoc(caseDir, doc);
    return readBlenderBlockoutLikeness(caseDir);
  }

  if (!fs.existsSync(preview) || fs.statSync(preview).size < 1024) {
    const doc = {
      ok: false,
      backend: "blender",
      reasons: ["缺少有效 renders/blender-preview.png（CLI 渲染失败？）"],
      fixHints: ["修好 build_scene.py 后 run_img2blender_build / 再 write"],
      scoredAt: new Date().toISOString(),
    };
    writeBlenderLikenessDoc(caseDir, doc);
    return readBlenderBlockoutLikeness(caseDir);
  }

  try {
    fs.copyFileSync(preview, blockoutPng);
  } catch {
    /* ignore */
  }
  await writeBlenderCmpBlockout(caseDir);

  const root = findImg2RootFromCaseDir(caseDir);
  if (!root) {
    const doc = {
      ok: false,
      backend: "blender",
      reasons: ["找不到 forge/stage4_review/score_blockout_likeness.py"],
      fixHints: ["检查 IMG2THINGJS_ROOT / projects/img2thingjs"],
      scoredAt: new Date().toISOString(),
    };
    writeBlenderLikenessDoc(caseDir, doc);
    return readBlenderBlockoutLikeness(caseDir);
  }

  const scorePy = path.join(
    root,
    "forge",
    "stage4_review",
    "score_blockout_likeness.py",
  );
  const py = resolvePythonBin();
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        py,
        [
          scorePy,
          "--reference",
          ref,
          "--render",
          blockoutPng,
          "--out",
          outFull,
        ],
        { cwd: root, windowsHide: true, env: process.env },
      );
      let err = "";
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
        reject(new Error("blender likeness 评分超时"));
      }, 120_000);
      child.stderr?.on("data", (d) => {
        err += String(d);
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else
          reject(
            new Error(
              `score_blockout_likeness exit=${code}: ${err.slice(-400)}`,
            ),
          );
      });
    });
  } catch (err) {
    const doc = {
      ok: false,
      backend: "blender",
      reasons: [
        `评分脚本失败: ${err instanceof Error ? err.message : String(err)}`.slice(
          0,
          400,
        ),
      ],
      fixHints: [
        "检查 Pillow / divine_eye；仍可对照 renders/cmp-blockout.png 改剪影后重写。",
      ],
      scoredAt: new Date().toISOString(),
    };
    writeBlenderLikenessDoc(caseDir, doc);
    return readBlenderBlockoutLikeness(caseDir);
  }

  // Annotate for Blender agents (keep silhouette numbers from scorer).
  try {
    if (fs.existsSync(outFull)) {
      const raw = JSON.parse(fs.readFileSync(outFull, "utf8")) as Record<
        string,
        unknown
      >;
      raw.backend = "blender";
      raw.cmp = "renders/cmp-blockout.png";
      raw.preview = "renders/blender-preview.png";
      if (Array.isArray(raw.fixHints)) {
        raw.fixHints = rewriteBlenderFixHints(
          raw.fixHints.map(String),
        );
      }
      if (typeof raw.hint === "string") {
        raw.hint = String(raw.hint)
          .replace(/capture blockout/gi, "rewrite build_scene.py + CLI")
          .replace(
            /可写 reviews\/editor-handoff[^。]*/gi,
            "可进 structural-pass（Boolean）",
          );
      }
      writeBlenderLikenessDoc(caseDir, raw);
    }
  } catch {
    /* ignore annotate */
  }

  // ThingJS-parity: multi-view mass/depth gate → persist into likeness JSON.
  const scored = readBlenderBlockoutLikeness(caseDir);
  const meta = readBlenderEnvelopeMeta(caseDir);
  return applyBlenderMultiViewBlockoutGate({
    caseDir,
    likeness: scored,
    envelope: meta.envelope,
    persist: true,
  });
}

export type BlenderInspect = {
  modelingBackend: "blender";
  sculptPass: BlenderPassId | null;
  scriptPath: string;
  scriptExists: boolean;
  glbExists: boolean;
  isStub: boolean;
  hasPodium: boolean;
  hasTower: boolean;
  hasStructuralDetail: boolean;
  hasBooleanCut: boolean;
  /** True void craft present (Boolean and/or displace). */
  hasStructuralVoidCraft?: boolean;
  /** Hard integrity failure — forbids review (fragmented / bool-stack / thin+Boolean). */
  voidIntegrityFail?: boolean;
  voidIntegrityReason?: string;
  /** Soft thin-core with displace craft — warn only; review + section probe still allowed. */
  voidIntegritySoftWarn?: boolean;
  hasFormFacades: boolean;
  facadeCount: number;
  hasMaterialMaps: boolean;
  materialHungCount: number;
  assetsMapsOnDisk: boolean;
  assetPngCount: number;
  hasStructuralPartsManifest: boolean;
  blockoutTodo: boolean;
  blockoutLikenessOk: boolean;
  blockoutLikenessReasons: string[];
  blockoutLikenessFixHints: string[];
  needsStructuralWork: boolean;
  structuralTodo: boolean;
  formTodo: boolean;
  materialTodo: boolean;
  floorTodo: boolean;
  hasGroundFloor: boolean;
  templateDefaultEnvelope: boolean;
  emptyScene: boolean;
  envelope: { w: number; d: number; h: number } | null;
  gateFailed: boolean;
  nextPass: BlenderPassId | null;
  previewPass: BlenderPassId;
  previewUrl: string;
  statusLabel: string;
  hint: string;
  objectNames: string[];
  /** Same chain as ThingJS: distinct front/rear/left/right evidence photos. */
  evidenceElevations: string[];
  /** Elevations with photos but no Blender openings/names yet. */
  missingEvidenceElevations: string[];
  /** Multi-view material: elevations lacking paint/asset tokens. */
  missingEvidenceMaps: string[];
  /** Multi-view blockout mass/depth gate (ThingJS parity). */
  blockoutMultiViewOk: boolean;
  blockoutMultiViewIssues: string[];
  /** Hard gate green; waiting for review_img2blender_stage. */
  needsStageReview: boolean;
  /** Current stage awaiting acceptance. */
  stageReviewPending: StageReviewId | null;
  /** Last review for pending stage failed (must fix geometry before re-review). */
  stageReviewFailed: boolean;
  /** Issues from last failed stage review. */
  stageReviewIssues: string[];
  /** Fix hints from last failed stage review. */
  stageReviewFix: string[];
  /** Fingerprints used for stage-review validity (script/mesh drift). */
  stageFingerprints: Partial<Record<StageReviewId, string>>;
  /** Enabled modeling stages (blockout always true). */
  pipelineStages: PipelineStages;
};

function listAssetPngs(caseDir: string): string[] {
  const dir = path.join(caseDir, "assets");
  if (!fs.existsSync(dir)) return [];
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => /\.png$/i.test(f))
      .map((f) => f.toLowerCase());
  } catch {
    return [];
  }
}

/**
 * Run case paint_facade_free.py with system Python → assets/*.png.
 * Blender write tool must call this after saving the paint script (agent often
 * only writes and never executes, leaving material gate stuck).
 */
export async function runBlenderPaintFacade(params: {
  caseDir: string;
  timeoutMs?: number;
}): Promise<{
  ok: boolean;
  pngCount: number;
  pngNames: string[];
  stdout: string;
  stderr: string;
  error?: string;
}> {
  const caseDir = path.resolve(params.caseDir);
  const script = path.join(caseDir, "paint_facade_free.py");
  if (!fs.existsSync(script)) {
    return {
      ok: false,
      pngCount: 0,
      pngNames: [],
      stdout: "",
      stderr: "",
      error: "缺少 paint_facade_free.py",
    };
  }
  fs.mkdirSync(path.join(caseDir, "assets"), { recursive: true });
  const py = resolvePythonBin();
  const timeoutMs = params.timeoutMs ?? 90_000;
  const { stdout, stderr, exitCode } = await new Promise<{
    stdout: string;
    stderr: string;
    exitCode: number;
  }>((resolve, reject) => {
    const child = spawn(py, [script], {
      cwd: caseDir,
      windowsHide: true,
      env: { ...process.env },
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      reject(new Error(`paint_facade_free.py 超时（>${timeoutMs}ms）`));
    }, timeoutMs);
    child.stdout?.on("data", (b) => {
      out += String(b);
      if (out.length > 80_000) out = out.slice(-60_000);
    });
    child.stderr?.on("data", (b) => {
      err += String(b);
      if (err.length > 80_000) err = err.slice(-60_000);
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(
        new Error(
          `无法启动 Python（${py}）跑 paint：${e.message}。请设置 PYTHON 或把 python 加入 PATH。`,
        ),
      );
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout: out, stderr: err, exitCode: code ?? 1 });
    });
  }).catch((e) => ({
    stdout: "",
    stderr: e instanceof Error ? e.message : String(e),
    exitCode: 1,
  }));

  const pngNames = listAssetPngs(caseDir);
  const ok = exitCode === 0 && pngNames.length >= 2;
  return {
    ok,
    pngCount: pngNames.length,
    pngNames,
    stdout,
    stderr,
    error: ok
      ? undefined
      : `paint 未产出 ≥2 张 png（exit=${exitCode} count=${pngNames.length}）：${(stderr || stdout).slice(-400)}`,
  };
}

function readBlenderObjectNames(caseDir: string): string[] {
  const full = path.join(caseDir, "reviews", "blender-build.json");
  if (!fs.existsSync(full)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as {
      objectNames?: string[];
    };
    return Array.isArray(raw.objectNames) ? raw.objectNames.map(String) : [];
  } catch {
    return [];
  }
}

const BLENDER_CLI_STATUS_REL = path.join("reviews", "blender-cli.json");

type BlenderCliStatus = {
  ok: boolean;
  error?: string;
  scriptMtimeMs: number;
  updatedAt: string;
};

function writeBlenderCliStatus(
  caseDir: string,
  status: Omit<BlenderCliStatus, "updatedAt">,
): void {
  const reviews = path.join(caseDir, "reviews");
  fs.mkdirSync(reviews, { recursive: true });
  fs.writeFileSync(
    path.join(caseDir, BLENDER_CLI_STATUS_REL),
    `${JSON.stringify(
      { ...status, updatedAt: new Date().toISOString() },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

function readBlenderCliStatus(caseDir: string): BlenderCliStatus | null {
  const full = path.join(caseDir, BLENDER_CLI_STATUS_REL);
  if (!fs.existsSync(full)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as BlenderCliStatus;
    if (!raw || typeof raw.ok !== "boolean") return null;
    return raw;
  } catch {
    return null;
  }
}

/**
 * Script saved but Blender CLI failed/timed out for this script mtime →
 * must not treat form as done and force-advance into material.
 */
function blenderCliHoldForScript(
  caseDir: string,
  scriptPath: string,
): { hold: boolean; error: string } {
  if (!fs.existsSync(scriptPath)) return { hold: false, error: "" };
  const cli = readBlenderCliStatus(caseDir);
  if (!cli || cli.ok) return { hold: false, error: "" };
  const scriptMtimeMs = fs.statSync(scriptPath).mtimeMs;
  if (Math.abs(scriptMtimeMs - Number(cli.scriptMtimeMs || 0)) > 2000) {
    return { hold: false, error: "" };
  }
  return {
    hold: true,
    error: String(cli.error || "Blender CLI 失败").slice(0, 220),
  };
}

function readBlenderEnvelopeMeta(caseDir: string): {
  templateDefaultEnvelope: boolean;
  emptyScene: boolean;
  envelope: { w: number; d: number; h: number } | null;
  booleanCutCount: number;
  maxMassPolygons: number;
  massIslandMax: number;
  massMidSliceMin: number | null;
  facadeCount: number;
  materialHung: string[];
} {
  const empty = {
    templateDefaultEnvelope: false,
    emptyScene: true,
    envelope: null as { w: number; d: number; h: number } | null,
    booleanCutCount: 0,
    maxMassPolygons: 0,
    massIslandMax: 1,
    massMidSliceMin: null as number | null,
    facadeCount: 0,
    materialHung: [] as string[],
  };
  const full = path.join(caseDir, "reviews", "blender-build.json");
  if (!fs.existsSync(full)) return empty;
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as {
      templateDefaultEnvelope?: boolean;
      emptyScene?: boolean;
      envelope?: { w?: number; d?: number; h?: number } | null;
      booleanCutCount?: number;
      maxMassPolygons?: number;
      massIslandMax?: number;
      massMidSliceMin?: number | null;
      facadeCount?: number;
      materialHung?: string[];
      objectNames?: string[];
    };
    const envelope =
      raw.envelope && typeof raw.envelope === "object"
        ? {
            w: Number(raw.envelope.w) || 0,
            d: Number(raw.envelope.d) || 0,
            h: Number(raw.envelope.h) || 0,
          }
        : null;
    let templateDefault = Boolean(raw.templateDefaultEnvelope);
    if (
      !templateDefault &&
      envelope &&
      Math.abs(envelope.w - 32) < 1.6 &&
      Math.abs(envelope.d - 16) < 2.2 &&
      Math.abs(envelope.h - 56) < 2.5
    ) {
      templateDefault = true;
    }
    const names = Array.isArray(raw.objectNames)
      ? raw.objectNames.map(String)
      : [];
    const facadeCount =
      Number(raw.facadeCount) ||
      names.filter((n) => /facade-/i.test(n)).length;
    // Union-renamed mains (mass-connected-*) are real mass; don't trust stale emptyScene flag.
    // CAD P0 uses cad-wall-* / floor — also counts as non-empty.
    const hasMassName = names.some((n) => /mass-/i.test(n));
    const hasCadGeom = names.some((n) =>
      /^(cad-wall-|cad-|floor$)/i.test(String(n)),
    );
    const emptyScene = hasMassName || hasCadGeom
      ? false
      : Boolean(raw.emptyScene) ||
        !names.some((n) => /mass-podium|mass-tower|mass-main/i.test(n));
    return {
      templateDefaultEnvelope: templateDefault,
      emptyScene,
      envelope,
      booleanCutCount: Number(raw.booleanCutCount) || 0,
      maxMassPolygons: Number(raw.maxMassPolygons) || 0,
      massIslandMax: Math.max(1, Number(raw.massIslandMax) || 1),
      massMidSliceMin:
        raw.massMidSliceMin == null ||
        Number.isNaN(Number(raw.massMidSliceMin))
          ? null
          : Number(raw.massMidSliceMin),
      facadeCount,
      materialHung: Array.isArray(raw.materialHung)
        ? raw.materialHung.map(String)
        : [],
    };
  } catch {
    return empty;
  }
}

/**
 * Heuristic gate for Blender scripts — mirrors ThingJS Todo fields so
 * continue / forced-advance can reuse the same phase machine.
 */
export function inspectBlenderCase(params: {
  caseDir: string;
  userId: string;
  caseName: string;
}): BlenderInspect {
  const caseDir = path.resolve(params.caseDir);
  syncBlenderPreviewHtml(caseDir);
  const scriptPath = path.join(caseDir, "scripts", "build_scene.py");
  const scriptExists = fs.existsSync(scriptPath);
  const content = scriptExists ? fs.readFileSync(scriptPath, "utf8") : "";
  const sculptPass = parseBlenderSculptPass(content);
  const glbExists = fs.existsSync(path.join(caseDir, "exports", "model.glb"));
  const objectNames = readBlenderObjectNames(caseDir);
  const {
    templateDefaultEnvelope,
    emptyScene: probedEmpty,
    envelope,
    booleanCutCount,
    maxMassPolygons,
    massIslandMax,
    massMidSliceMin,
    facadeCount: probedFacadeCount,
    materialHung,
  } = readBlenderEnvelopeMeta(caseDir);
  const joined = `${content}\n${objectNames.join("\n")}`;
  const scriptDeclaresEmpty = /EMPTY_SCENE\s*=\s*True/i.test(content);
  const scriptKeepsScaffoldDims =
    /W\s*,\s*D\s*,\s*H\s*=\s*32(?:\.0)?\s*,\s*16(?:\.0)?\s*,\s*56(?:\.0)?/.test(
      content,
    ) || /TEMPLATE_DEFAULT_ENVELOPE\s*=\s*True/i.test(content);

  const isStub =
    /mass-front-west|mass-rear-west|courtyard-ish|stub massing/i.test(content) ||
    (/mass-front-east/i.test(content) && /mass-rear-east/i.test(content));
  const hasPodium = /mass-podium|mass-base\b|mass-plinth/i.test(joined);
  const hasTower = /mass-tower|mass-main|tower-shaft/i.test(joined);
  const emptyScene =
    probedEmpty ||
    scriptDeclaresEmpty ||
    (!hasPodium && !hasTower);
  // Disk mesh evidence only (img2blender). ThingJS gates are separate.
  // Naming is free — cue-*/structural-* optional. Do NOT treat mass-*-parapet
  // alone as structural (that let pure blockout leapfrog into material).
  const hasStructuralDetail = objectNames.some((n) =>
    /^(cue-|structural[-_])/i.test(n),
  );
  const openingNameHits = objectNames.filter((n) =>
    /void|cut|window|door|opening|reveal|recess|jamb|portal|拱|窗|门洞/i.test(
      n,
    ),
  ).length;
  const scriptHasBoolean = scriptHasStructuralBoolean(content);
  const scriptHasDisplace = scriptHasStructuralDisplaceCraft(content);
  const scriptHasVoidCraft = scriptHasStructuralVoidCraft(content);
  // Never trust stale blender-build.json booleanCutCount after a rewrite that
  // dropped Boolean (e.g. blockout-only pavilion roofs) — that skipped
  // structural/form and forced material.
  // Probe often under-counts after to_mesh export; reconcile with cut-effects/script.
  const boolReconcile = reconcileBooleanCutCount({
    caseDir,
    probeCount: booleanCutCount,
    script: content,
  });
  const effectiveBoolCount = scriptHasBoolean ? boolReconcile.count : 0;
  const hasBooleanCut =
    effectiveBoolCount > 0 ||
    (scriptHasBoolean && maxMassPolygons > 12);
  // Rich mesh after real cuts / displace craft — not a fixed "must Boolean" recipe.
  // cue-* / window names alone do NOT count (dark sticker boxes ≠ openings).
  const structuralMeshRich = maxMassPolygons >= 36;
  const hasDisplaceVoid =
    scriptHasDisplace && (structuralMeshRich || maxMassPolygons >= 24);
  const hasDeepenedOpenings =
    effectiveBoolCount >= 2 ||
    hasDisplaceVoid ||
    (hasBooleanCut && structuralMeshRich) ||
    (hasBooleanCut &&
      maxMassPolygons >= 24 &&
      (hasStructuralDetail || openingNameHits >= 2)) ||
    (scriptHasVoidCraft && structuralMeshRich);
  const boolStackRisk = detectBooleanStackRisk(content);
  // Volume integrity: thin-core budget aligns with section-probe (displace soft).
  const envelopeShort =
    envelope && envelope.w > 0 && envelope.d > 0
      ? Math.min(envelope.w, envelope.d)
      : 0;
  const coreRatio = thinCoreFailRatio({
    script: content,
    booleanCutCount: effectiveBoolCount,
    boolStackRisk: boolStackRisk.risk,
  });
  const thinCore =
    envelopeShort > 0 &&
    massMidSliceMin != null &&
    massMidSliceMin < envelopeShort * coreRatio;
  const fragmentedMass = massIslandMax >= 2;
  // Form / displace: island scrap must not hard-yank back to structural.
  const softFragment =
    blenderPassAtLeast(sculptPass, "form-refinement") ||
    scriptUsesDisplaceVoid(content);
  const integrityBlock = classifyVoidIntegrityBlock({
    thinCore,
    fragmentedMass,
    boolStackRisk: boolStackRisk.risk,
    script: content,
    booleanCutCount: effectiveBoolCount,
    softFragment,
  });
  const voidIntegrityFail = integrityBlock.hard;
  const voidIntegritySoftWarn =
    integrityBlock.softThinCore || Boolean(integrityBlock.softFragment);
  const voidIntegrityReason = fragmentedMass
    ? integrityBlock.softFragment
      ? `主量连通域偏碎（${massIslandMax}）— 造型/位移档软警告，不打回结构；若仍在结构档请清布尔碎屑或整段重捏。`
      : `主量网格已碎成 ${massIslandMax} 段连通域：须从干净主量按主空原语整段重捏，禁止再叠切。`
    : thinCore
      ? `主量中段截面过细（约 ${massMidSliceMin!.toFixed(1)} < 外包络短边 ${envelopeShort.toFixed(1)}×${coreRatio}）：` +
        (integrityBlock.softThinCore
          ? `细核偏紧（位移浅带软警告，仍可验收/截面探针；勿再叠布尔加深）。`
          : `细核不合格，须减凹深或改用位移原语保连通。`)
      : boolStackRisk.reason;
  const facadeCount =
    probedFacadeCount ||
    objectNames.filter((n) => /facade-/i.test(n)).length;
  const scriptHasSolidify = /solidify|SOLIDIFY|Solidify/i.test(content);
  const scriptHasBevel =
    /bevel_edges\s*\(|modifiers\.new\([^)]*BEVEL|mod\.type\s*=\s*['"]BEVEL['"]|\.bevel\b/i.test(
      content,
    );
  // Reference-visible form features (造型) — NOT structural columns alone / NOT boolean count.
  const hasFormFeatureGeom =
    /rooftop|roof-plant|设备间|阳台|balcony|glass-lobby|curtain.?pavilion|弧面|pilotis|柱廊|mass-pavilion|curve|spin|cylinder.*lobby|lobby.*cylinder/i.test(
      `${content}\n${objectNames.join("\n")}`,
    ) ||
    objectNames.some((n) =>
      /rooftop|plant|balcony|lobby|pavilion|glass-|curtain|弧|门厅|设备|canopy/i.test(
        n,
      ),
    );
  const hasEntryCut =
    /entry|entrance|lobby|portal|arcade|门厅|入口|门廊|front-entry|colonnade/i.test(
      `${content}\n${objectNames.join("\n")}`,
    );
  const hasFloorBandRhythm =
    /window-band|floor-band|ribbon|rear-band|front-band|横带|层间窗|spandrel/i.test(
      `${content}\n${objectNames.join("\n")}`,
    ) ||
    (
      content.match(
        /recess\([^)]*(?:tower|mass-tower)[^)]*,\s*['"][^'"]*(?:band|window|floor|ribbon)/gi,
      ) || []
    ).length >= 4;
  const hasFrontTallBays =
    /recess\([^)]*(?:tower|mass-tower)[^)]*,\s*['"][^'"]*(?:front-bay|recess-bay|vertical-bay|front-recess)/i.test(
      content,
    );
  const hasFrontFloorBands =
    /recess\([^)]*(?:tower|mass-tower)[^)]*,\s*['"][^'"]*front-(?:band|window|ribbon)/i.test(
      content,
    );
  // 主立面只有通高竖凹、却无按层横带 → 结构敷衍（靠贴图装窗）。
  const tallVerticalBayOnly =
    (hasFrontTallBays && !hasFrontFloorBands) ||
    (!hasFloorBandRhythm && hasFrontTallBays);
  // Any Bevel forbidden (mass / detail / facade / cue) — keep sharp boxes only.
  const hasMassBevelSpam = detectMassBevelSpam(content);
  const scriptHasMeshCraft =
    /bpy\.ops\.mesh\.(inset|extrude|bevel|bridge|knife)|transform\.edge_crease|bmesh|from_pydata/i.test(
      content,
    );
  // Wallpaper spam: many thin facade-* boxes stuck on good massing (ruins silhouette).
  const facadeSpam = facadeCount > 6;
  const assetPngs = listAssetPngs(caseDir);
  const assetsMapsOnDisk = assetPngs.length > 0;
  const materialHungCount = materialHung.length;
  const scriptHangsMaps =
    /ShaderNodeTexImage|bpy\.data\.images\.load|load_image_mat|TEX_IMAGE|Image Texture/i.test(
      content,
    ) && /(?:facade-|mass-)/i.test(content);
  // Disk evidence only: script mentioning images.load is NOT enough
  // (CN Blender often crashes on nodes.get('Principled BSDF') → gray clay, gate used to false-pass).
  const hasMaterialMaps =
    assetsMapsOnDisk &&
    assetPngs.length >= 2 &&
    materialHungCount >= 1 &&
    scriptHangsMaps;
  const hasStructuralPartsManifest = fs.existsSync(
    path.join(caseDir, "reviews", "structural-parts.json"),
  );
  const hasGroundFloor = /\bfloor\b/.test(joined);

  // Phase locks (ThingJS parity): once SCULPT_PASS advances, earlier gates
  // stay closed — form/material edits must NOT yank back to structural/blockout.
  const pastBlockout = blenderPassAtLeast(sculptPass, "structural-pass");
  const pastStructural = blenderPassAtLeast(sculptPass, "form-refinement");
  const pastForm = blenderPassAtLeast(sculptPass, "material-pass");

  // Blockout: mass-* + capture likeness + multi-view mass/depth (ThingJS parity).
  const stillScaffoldEnvelope =
    templateDefaultEnvelope || scriptKeepsScaffoldDims;
  const scriptMtime = scriptExists
    ? fs.statSync(scriptPath).mtimeMs
    : null;
  // Past blockout: ignore script-mtime stale check (structural/material writes
  // always touch build_scene.py and would otherwise flip likeness to false).
  const likeness = applyBlenderMultiViewBlockoutGate({
    caseDir,
    likeness: readBlenderBlockoutLikeness(
      caseDir,
      pastBlockout ? null : scriptMtime,
    ),
    envelope,
    scriptContent: content,
    persist: false,
  });
  const geometricBlockoutOk =
    !isStub &&
    !emptyScene &&
    hasPodium &&
    hasTower &&
    !stillScaffoldEnvelope;
  const evidenceElevations = listEvidenceElevations(caseDir);
  const perspectiveStep = detectForeshorteningSteppedMassHeights(content);
  // Blockout hard = real mass only. Perspective / silhouette = soft tip (avoid box-loop).
  const multiViewMassOk = likeness.multiViewOk !== false;
  const blockoutOkRaw = geometricBlockoutOk && !hasMassBevelSpam;
  const blockoutOk = pastBlockout ? true : blockoutOkRaw;
  const blockoutTodo = pastBlockout ? false : !blockoutOkRaw;

  // Multi-view evidence chain (same as ThingJS): each labeled elevation photo
  // must get matching openings/craft — not invent side/rear from capture alone.
  const missingEvidenceElevList = missingEvidenceBlenderElevations(
    caseDir,
    content,
    objectNames,
  );
  const multiViewEvidence =
    evidenceElevations.length >= 2 && missingEvidenceElevList.length === 0;
  // Fallback when only one capture photo: still require some side/rear craft.
  const openingJoined = objectNames
    .filter((n) =>
      /void|cut|window|door|opening|reveal|recess|jamb|portal|拱|窗|门洞/i.test(
        n,
      ),
    )
    .join("\n");
  const hasPeripheralOpenings =
    evidenceElevations.length >= 2
      ? multiViewEvidence
      : /(?:rear|back|north|west|east|side|后|侧|西|东|北).*(?:window|void|cut|opening|reveal|door|窗|门)|(?:window|void|cut|opening|reveal|door|窗|门).*(?:rear|back|north|west|east|side|后|侧|西|东|北)/i.test(
          `${openingJoined}\n${content}`,
        ) ||
        booleanCutCount >= 5 ||
        (scriptHasDisplace && structuralMeshRich);

  const weakSide = detectWeakSideOpenings({
    script: content,
    evidenceElevations,
    envelopeD: envelope?.d ?? null,
  });
  const detailPolicy = modelingDetailPolicy(
    readModelingDetailFromDir(caseDir),
  );
  const pipelineStages = readPipelineStagesFromDir(caseDir);
  // Structural: 真凹/开口（Boolean 或位移原语均可）；高档 Boolean 配额仅在走布尔时生效。
  // 未启用结构档 → 直接过关。通用体积完整性：禁细核/碎段/叠刀。
  const boolQuotaOk =
    scriptHasDisplace && hasDisplaceVoid
      ? true
      : effectiveBoolCount >= detailPolicy.minBooleanCuts;
  // Structural vision/best-effort pass means the stage is released for pipeline
  // purposes — do not keep the UI/agent parked on structural soft fails.
  const structuralReview = loadStageReview(caseDir, "structural");
  const structuralBeReleased = isStructuralBestEffortReview(structuralReview);
  const structuralVisionReleased = Boolean(structuralReview?.pass);
  const structuralReleased =
    structuralBeReleased || structuralVisionReleased;
  // Once released, void/bevel must NOT reopen structural (form detail fights).
  const voidBlocksStructural = voidIntegrityFail && !structuralReleased;
  const structuralOkRaw =
    scriptHasVoidCraft &&
    (hasBooleanCut || hasDisplaceVoid) &&
    hasDeepenedOpenings &&
    boolQuotaOk &&
    !weakSide.weak &&
    hasPeripheralOpenings &&
    !hasMassBevelSpam &&
    !voidBlocksStructural;
  const structuralOk = pipelineStages.structural ? structuralOkRaw : true;
  const needsStructuralWorkRaw = blockoutTodo
    ? false
    : pipelineStages.structural
      ? !structuralOk
      : false;
  let needsStructuralWork = resolveNeedsStructuralWork({
    structuralReleased,
    pastStructural,
    voidIntegrityFail,
    hasMassBevelSpam,
    needsStructuralWorkRaw,
  });
  let structuralTodo = needsStructuralWork;

  // Form: Boolean ≠ 造型。高档：体块 pavilion/from_pydata 屋顶不够，须额外细部。
  // Equipment: ignore building Fitout/craft/facade — use equipment-parts gate.
  const equipmentCase = isEquipmentCase(caseDir);
  const equipmentFormGate = equipmentCase
    ? assessEquipmentScriptGate({
        script: content,
        familyId: readEquipmentFamilyFromDir(caseDir),
        stage: "form-refinement",
        caseParts: readEquipmentPartsFromDir(caseDir),
      })
    : null;
  const formGeomOkBase =
    scriptHasSolidify || scriptHasMeshCraft || hasFormFeatureGeom;
  const highForm = detailPolicy.formRequiresExtraCraft
    ? assessHighDetailFormCraft(content)
    : {
        ok: true,
        reason: "",
        wallReadable: true,
        wrapAround: true,
        craftClasses: [],
        walls: true,
        eaves: true,
        rails: true,
        roofLift: true,
      };
  const formExtraOk = equipmentCase ? true : highForm.ok;
  const formGeomOk = equipmentCase
    ? Boolean(equipmentFormGate?.ok)
    : formGeomOkBase && formExtraOk;
  const formOkRaw = equipmentCase
    ? formGeomOk && !hasMassBevelSpam
    : formGeomOk && !facadeSpam && !hasMassBevelSpam;
  const formOk = pipelineStages.form ? formOkRaw : true;
  const hasFormFacades = formOk;
  const formTodoRaw =
    blockoutTodo || needsStructuralWork
      ? false
      : pipelineStages.form
        ? !formOk
        : false;
  // Do NOT clear formTodo just because SCULPT_PASS leapt to material-pass.
  // Require form vision release (or best-effort pass) before treating form as done.
  const formVisionReleased = Boolean(loadStageReview(caseDir, "form")?.pass);
  let formTodo = !pipelineStages.form
    ? false
    : formVisionReleased && formOk && formExtraOk
      ? false
      : pastForm && formOk && formExtraOk
        ? false // hard gate green so form review/best-effort can run; write gate still blocks material
        : formTodoRaw;

  const paintPath = path.join(caseDir, "paint_facade_free.py");
  const paintContent = fs.existsSync(paintPath)
    ? fs.readFileSync(paintPath, "utf8")
    : "";
  const missingEvidenceMapList = missingEvidenceBlenderMaps(
    caseDir,
    paintContent,
    assetPngs,
  );
  const weakSidePaint = detectWeakSidePaint({
    paintContent,
    evidenceElevations,
    assetPngs,
  });
  const weakGlobalUv = detectSharedGlobalFacadeUv({
    scriptContent: content,
  });
  const weakAnnexMat = detectAnnexMaterialSkipped({
    scriptContent: content,
  });
  const weakSparseSide = detectSparseSideFacadePaint({
    paintContent,
    scriptContent: content,
    maxWindowU: detailPolicy.sparseSideMaxWindowU,
  });
  const weakDetailPaint = detectWeakDetailPaint({
    paintContent,
    policy: detailPolicy,
  });
  const hasSiteProps = objectNames.some((n) => /^site[-_]/i.test(n));
  const markedNoSite = /no-site\s*:/i.test(content);
  const weakSiteDetail =
    detailPolicy.requireSiteOrNoSite && !hasSiteProps && !markedNoSite;
  const materialOkRaw =
    hasMaterialMaps &&
    !weakSidePaint.weak &&
    !weakGlobalUv.weak &&
    !weakAnnexMat.weak &&
    !weakSparseSide.weak &&
    !weakDetailPaint.weak &&
    !weakSiteDetail &&
    (evidenceElevations.length < 2 || missingEvidenceMapList.length === 0);
  const materialOk = pipelineStages.material ? materialOkRaw : true;
  let materialTodo =
    blockoutTodo || needsStructuralWork || formTodo
      ? false
      : pipelineStages.material
        ? !materialOk
        : false;
  const siteContextSoftWarn =
    !materialTodo &&
    materialOk &&
    !hasSiteProps &&
    !markedNoSite
      ? "软提示：参考若有绿化/车辆/地坪，须补 site-ground* / site-green* / site-car*；纯立面特写请在脚本注释 no-site: closeup"
      : null;

  // Blender keeps floor from blockout; no separate floorTodo after material.
  const floorTodo = false;

  // CLI timeout/fail after a "form-looking" script must NOT clear formTodo and
  // force-advance into material (common with heavy wrap-around detail).
  const cliHold = blenderCliHoldForScript(caseDir, scriptPath);
  let cliHoldHint = "";
  if (cliHold.hold) {
    cliHoldHint = `脚本已保存但 CLI 失败：${cliHold.error}。禁止跳 material；先简化/修 scripts/build_scene.py 再写并等 build 成功。`;
    if (blenderPassAtLeast(sculptPass, "material-pass")) {
      materialTodo = true;
      formTodo = false;
      needsStructuralWork = false;
    } else if (blenderPassAtLeast(sculptPass, "form-refinement")) {
      formTodo = true;
      materialTodo = false;
      needsStructuralWork = false;
    } else if (blenderPassAtLeast(sculptPass, "structural-pass")) {
      needsStructuralWork = true;
      formTodo = false;
      materialTodo = false;
    } else {
      formTodo = false;
      materialTodo = false;
    }
    structuralTodo = needsStructuralWork;
  }

  // Stage acceptance: hard-gate green ≠ release. Vision review must pass.
  const scriptMtimeMs = scriptExists ? fs.statSync(scriptPath).mtimeMs : 0;
  const fpBase = {
    scriptMtimeMs,
    maxMassPolygons,
    booleanCutCount: effectiveBoolCount,
    materialHungCount,
    assetPngCount: assetPngs.length,
  };
  const blockoutHardOk = !blockoutTodo;
  const structuralHardOk = blockoutHardOk && !needsStructuralWork;
  const formHardOk = structuralHardOk && !formTodo;
  const materialHardOk = formHardOk && !materialTodo;
  const stageFp = (stage: StageReviewId) =>
    computeStageFingerprint({
      ...fpBase,
      booleanCutCount: stage === "blockout" ? 0 : fpBase.booleanCutCount,
      materialHungCount:
        stage === "material" ? fpBase.materialHungCount : 0,
      assetPngCount: stage === "material" ? fpBase.assetPngCount : 0,
    });
  const stageFingerprints: Partial<Record<StageReviewId, string>> = {
    blockout: stageFp("blockout"),
    structural: stageFp("structural"),
    form: stageFp("form"),
    material: stageFp("material"),
  };
  const pendingReview = resolvePendingStageReview({
    caseDir,
    blockoutHardOk,
    structuralHardOk,
    formHardOk,
    materialHardOk,
    fingerprints: stageFingerprints,
    enabledStages: pipelineStages,
    // Form/material script edits change mtime → fingerprint; freeze earlier passes.
    releasedLocks: {
      blockout: pastBlockout,
      structural: pastStructural,
      form: pastForm,
    },
  });
  const needsStageReview = Boolean(pendingReview.pending);
  const stageReviewPending: StageReviewId | null = pendingReview.pending;
  const stageReviewFailed = Boolean(pendingReview.lastFail);
  const stageReviewIssues = (pendingReview.lastFail?.issues || []).slice(0, 4);
  const stageReviewFix = (pendingReview.lastFail?.fix || []).slice(0, 4);

  let nextPass: BlenderPassId | null = "blockout";
  let previewPass: BlenderPassId = "blockout";
  let statusLabel = "Blender · 体块";
  const blockoutStrat = blockoutStrategyCopy(caseDir);
  const multiViewBlockoutHint = blockoutStrat.multiView
    ? `证据面=${blockoutStrat.elevations.join("+")}：正/背定宽、左/右定进深。`
    : "单图：锁主体个数与高宽比；并推理背面主母题写入 mass（禁正面有戏背面空）。";
  let hint = `空场景起步：${blockoutStrat.rule} SCULPT_PASS='blockout'；EMPTY_SCENE=False。禁止套默认 32×16×56。`;
  let gateFailed = true;

  // Silhouette is soft: hard pass tracks blockoutOkRaw (geometry + multi-view mass).
  const likenessOkForReport = pastBlockout ? true : blockoutOkRaw;
  const likenessReasonsForReport = pastBlockout
    ? []
    : blockoutOkRaw
      ? []
      : [
          ...(likeness.multiViewIssues || []),
          ...(!geometricBlockoutOk
            ? ["缺少 mass-podium-* / mass-tower-* 或仍是脚手架"]
            : []),
          ...(hasMassBevelSpam ? ["禁止任何 Bevel 倒角（含 detail-*）"] : []),
        ];
  const likenessHintsForReport = pastBlockout
    ? []
    : filterBlockoutFixHintsForEvidence(caseDir, [
        ...(!likeness.ok
          ? [
              `软提示（剪影不硬拦）：${(likeness.reasons || []).slice(0, 1).join("") || "cmp 偏差"}`,
            ]
          : []),
        ...(likeness.fixHints || []),
      ]);

  if (blockoutTodo) {
    nextPass = "blockout";
    previewPass = "blockout";
    statusLabel = emptyScene
      ? "Blender · 空场景"
      : stillScaffoldEnvelope
        ? "Blender · 仍是默认体块"
        : hasMassBevelSpam
          ? "Blender · 体块禁止倒角"
          : geometricBlockoutOk && !likenessHardOk
            ? "Blender · 体块剪影未过"
            : geometricBlockoutOk && !multiViewMassOk
              ? "Blender · 体块未结合多视角"
              : "Blender · 体块未过";
    const filteredHints = filterBlockoutFixHintsForEvidence(
      caseDir,
      likeness.fixHints || [],
    );
    const likenessHint =
      filteredHints[0] ||
      likeness.reasons[0] ||
      "对照 renders/cmp-blockout.png（左参考右白模）改剪影";
    hint = perspectiveStep.stepped
      ? `体块未过（透视消解）：${perspectiveStep.reason} 立刻 rewrite：同檐口 + 同排接近同宽同进深。`
      : isStub
      ? "仍是 stub/多楼院落。立刻 rewrite scripts/build_scene.py 为单主楼+基座剪影。"
      : emptyScene
        ? `当前是空场景（仅灯光/相机）。${multiViewBlockoutHint} 从零写 blockout：mass-podium-* + mass-tower-*（可用 geom_ops.add_box），EMPTY_SCENE=False；禁止沿用任何默认外包络。`
        : stillScaffoldEnvelope
          ? `仍是旧脚手架默认外包络${envelope ? `（约 ${envelope.w}×${envelope.d}×${envelope.h}）` : "（32×16×56）"}。整文件按参考重写剪影（${blockoutStrat.multiView ? "含侧立面进深" : "先锁高宽比"}）。`
          : !geometricBlockoutOk
            ? `体块缺少 mass-podium-* / mass-tower-*。${multiViewBlockoutHint}后再推进。`
            : hasMassBevelSpam
              ? "体块未过：mass-* 被全局 Bevel 倒角（轮廓发圆、浪费面）。删掉 box(..., bevel=…) / modifiers BEVEL，保持横平竖直直角盒；改完 rewrite build_scene.py。"
              : !likenessHardOk
                ? `体块剪影硬拦未过：${likeness.reasons.slice(0, 2).join("；") || likenessHint}。对照 cmp-blockout 改 mass；禁止跳 structural。`
                : !multiViewMassOk
                  ? `体块几何有了，但多视角进深未过：${likeness.multiViewIssues?.slice(0, 2).join("；") || likenessHint}。${blockoutStrat.failNudge}。改完 rewrite build_scene.py；禁止跳 structural。`
                  : `体块未过：${blockoutStrat.failNudge}。改完 rewrite build_scene.py；禁止跳 structural。`;
  } else if (needsStageReview && stageReviewPending) {
    const reviewPassMap: Record<StageReviewId, BlenderPassId> = {
      blockout: "blockout",
      structural: "structural-pass",
      form: "form-refinement",
      material: "material-pass",
    };
    nextPass = reviewPassMap[stageReviewPending];
    previewPass = nextPass;
    statusLabel = stageReviewFailed
      ? `Blender · 验收未过 ${stageReviewPending}`
      : `Blender · 待验收 ${stageReviewPending}`;
    hint =
      pendingReview.hint ||
      (stageReviewFailed
        ? `验收未过 ${stageReviewPending}：先按 issues/fix rewrite scripts/build_scene.py，再 review_img2blender_stage。禁止只重复验收。`
        : `硬门禁已过。立刻 review_img2blender_stage(stage=${stageReviewPending})；未验收禁止进下一档。`);
    gateFailed = true;
  } else if (needsStructuralWork) {
    nextPass = "structural-pass";
    previewPass = "structural-pass";
    statusLabel = hasMassBevelSpam
      ? "Blender · 禁止倒角"
      : voidIntegrityFail
        ? "Blender · 结构体积完整性"
        : !scriptHasVoidCraft
          ? "Blender · 结构缺真凹空"
          : weakSide.weak
            ? "Blender · 侧面假凹凸"
            : "Blender · 结构缺深化";
    const refSoft: string[] = [];
    if (weakSide.softTip) refSoft.push(weakSide.softTip);
    if (tallVerticalBayOnly) {
      refSoft.push(
        "软提示：若参考主立面是层间横带，再做 front-band；参考没有就不要硬挖。",
      );
    }
    if (!hasEntryCut) {
      refSoft.push("软提示：参考有入口/柱廊才做；没有不要硬挖门洞。");
    }
    if (!hasFloorBandRhythm) {
      refSoft.push("软提示：参考有层间窗带才做 band；平墙不要强行开横槽。");
    }
    hint = hasMassBevelSpam
      ? "未过：禁止任何 Bevel（mass/detail/facade/cue 都不行）。删 modifiers BEVEL / bevel=…；直角盒 + 按主空原语真凹（位移或 Boolean）。"
      : voidIntegrityFail
        ? `结构未过（体积完整性）：${voidIntegrityReason} ${STRUCTURAL_VOID_OP_RULE}`
        : !scriptHasVoidCraft
          ? `结构未过：对照证据图做主结构凹/开口。${STRUCTURAL_VOID_OP_RULE} 现 bool=${effectiveBoolCount} displace=${scriptHasDisplace ? 1 : 0}。无凹不硬挖；禁止跳 form。`
          : !boolQuotaOk
            ? `结构未过（精细度·${detailPolicy.labelZh}）：走布尔时须≥${detailPolicy.minBooleanCuts}（现 ${effectiveBoolCount}）；或改用插边/推面位移原语。禁止密网格空壳。`
            : weakSide.weak
              ? `结构未过：${weakSide.reason}`
              : evidenceElevations.length >= 2 && missingEvidenceElevList.length
                ? `结构未过：多视角证据缺开口 ${missingEvidenceElevList.join(",")}——仅当该向照片上看得见洞口/凹进时才挖；平墙可留实。禁止跳档。${refSoft.slice(0, 1).join("")}`
                : !hasPeripheralOpenings
                  ? `结构未过：有侧/背证据图时按图补；图是实墙就留实墙，不要为过门禁乱挖。${refSoft.slice(0, 1).join("")}`
                  : `结构未过：对照证据图深化可见凹凸（bool=${effectiveBoolCount}）。口令：有凹才凹，无凹不硬挖；按主空组织选原语。禁止跳 form/material。${refSoft.slice(0, 2).join("")}`;
    gateFailed = true;
  } else if (formTodo) {
    nextPass = "form-refinement";
    previewPass = "form-refinement";
    let formSubHint = "";
    if (!equipmentCase) {
      try {
        const formSub = resolveCurrentFormSubstage({
          caseDir,
          highDetail: detailPolicy.formRequiresExtraCraft,
        });
        if (!formSub.allDone) {
          formSubHint = formSub.hint;
          statusLabel =
            formSub.current === "fitout"
              ? "Blender · 造型·Fitout"
              : formSub.current === "ring"
                ? "Blender · 造型·环楼"
                : "Blender · 造型·点缀";
        }
      } catch {
        formSubHint = "";
      }
    }
    if (hasMassBevelSpam) {
      statusLabel = "Blender · 禁止倒角";
    } else if (equipmentCase) {
      statusLabel = cliHold.hold
        ? "Blender · CLI 失败（细部）"
        : !formGeomOk
          ? "Blender · 细部零件未齐"
          : "Blender · 细部零件";
    } else if (!formSubHint) {
      statusLabel = cliHold.hold
        ? "Blender · CLI 失败（造型）"
        : facadeSpam
        ? "Blender · 造型贴纸过多"
        : detailPolicy.formRequiresExtraCraft && !formExtraOk
          ? "Blender · 高细缺细部几何"
          : !formGeomOk
            ? "Blender · 造型未对照参考"
            : "Blender · 造型";
    } else if (cliHold.hold) {
      statusLabel = "Blender · CLI 失败（造型）";
    }
    const softPerspective = perspectiveStep.stepped
      ? `软提示·透视：${perspectiveStep.reason.slice(0, 60)}。`
      : "";
    const softMv = !multiViewMassOk
      ? `软提示·进深：${(likeness.multiViewIssues || []).slice(0, 1).join("")}。`
      : "";
    const equipmentFormHint =
      equipmentFormGate && !equipmentFormGate.ok
        ? `细部零件未过：${equipmentFormGate.reasons.slice(0, 3).join("；")}。按 reviews/equipment-parts.json 补 detail-*/cue-*；禁止套建筑 Fitout/环楼/点缀；禁止跳 material。`
        : "细部硬门禁已绿：立刻 review_img2blender_stage(stage=form) 放行后再 material；禁止空转建筑 Fitout。";
    hint = cliHoldHint
      ? cliHoldHint
      : hasMassBevelSpam
        ? "造型未过：禁止任何 Bevel（detail/facade/cue/mass 都不行）。删 modifiers BEVEL 与 bevel=…，保持直角棱边。"
      : equipmentCase
        ? equipmentFormHint
      : formSubHint
        ? `${formSubHint} 禁止一次堆齐所有细部；结构已放行禁止打回。${softPerspective}`
      : facadeSpam
      ? `造型未过：facade-* 贴纸过多（${facadeCount}）。删贴板，用几何推敲。禁止跳 material。`
      : detailPolicy.formRequiresExtraCraft && !formExtraOk
        ? `造型未过：${highForm.reason || "精细度·高细部不足"}。禁止直接 material。${softPerspective}`
        : !formGeomOk
          ? `造型未过（敷衍）：Boolean 次数不算造型。门厅/阳台/出檐做成几何；细部须环楼同构（禁只正面一排）；图不清按常识补咬合简模。禁止悬空细棍；可用 Solidify/Inset。禁止直接 material 交差。${softPerspective}${softMv}${weakSide.softTip ? weakSide.softTip : ""}`
          : `造型未过：对照参考补细节；环楼咬合，禁止正面戏台、背面光盒。禁 Image Texture；禁止跳 material。${softPerspective}`;
    gateFailed = true;
  } else if (materialTodo) {
    nextPass = "material-pass";
    previewPass = "material-pass";
    statusLabel = cliHoldHint
      ? "Blender · CLI 失败（材质）"
      : !assetsMapsOnDisk
        ? "Blender · 材质缺贴图"
        : materialHungCount < 1
          ? "Blender · 材质未挂图"
          : weakGlobalUv.weak
            ? "Blender · 材质UV乱套"
            : weakAnnexMat.weak
              ? "Blender · 附属体未挂材质"
              : weakDetailPaint.weak
                ? "Blender · 精细度贴图不够"
                : weakSiteDetail
                  ? "Blender · 高精细缺场地"
                  : weakSparseSide.weak
                    ? "Blender · 侧立面浮窗敷衍"
                    : weakSidePaint.weak
                      ? "Blender · 侧立面贴图敷衍"
                      : missingEvidenceMapList.length
                        ? "Blender · 材质缺分面"
                        : "Blender · 材质";
    hint = cliHoldHint
      ? `${cliHoldHint} 若 load_image_mat TypeError：删掉重复 material-pass，改用 geom_ops.load_image_mat(bpy, name, path, (0.45,0.45,0.48,1))；禁止 inspect.signature/**kwargs。`
      : !assetsMapsOnDisk
        ? `材质未过：assets/ 无 png（现 ${assetPngs.length}）。必须 ① paint_facade_free.py 对照全部视角自绘 ② 落盘 ≥2 张 ③ material-pass 挂到 mass-*。禁止空催写。`
        : materialHungCount < 1
          ? `assets 已有 ${assetPngs.length} 张，但磁盘 mesh 未挂 Image Texture（hung=0）。用 geom_ops.load_image_mat(bpy, name, path, rgba) 或按 type=='BSDF_PRINCIPLED' 找节点（禁止 nodes.get('Principled BSDF')；禁止 inspect.signature/**kwargs）。`
          : weakGlobalUv.weak
            ? `材质未过：${weakGlobalUv.reason}`
            : weakAnnexMat.weak
              ? `材质未过：${weakAnnexMat.reason}`
              : weakDetailPaint.weak
                ? `材质未过：${weakDetailPaint.reason}`
                : weakSiteDetail
                  ? `材质未过（精细度·高）：须补 site-ground*/site-green*/site-car*，或脚本注释 no-site: closeup。`
                  : weakSparseSide.weak
                    ? `材质未过：${weakSparseSide.reason}`
                    : weakSidePaint.weak
                      ? `材质未过：${weakSidePaint.reason}`
                      : missingEvidenceMapList.length
                        ? `材质未过：多视角证据缺分面贴图 ${missingEvidenceMapList.join(",")}。按图绘各向。`
                        : [
                            "造型已过。完成 paint→assets→挂 mass-*。主楼世界 UV；侧墙按证据画满或实墙分缝（禁浮窗列）；hall/canopy 玻璃/素色。",
                            weakSide.softTip || "",
                          ]
                            .filter(Boolean)
                            .join("");
    gateFailed = true;
  } else {
    nextPass = null;
    previewPass = "material-pass";
    statusLabel = "Blender · 主流程完成";
    hint = siteContextSoftWarn
      ? `四阶段完成（几何/贴图门禁过）。${siteContextSoftWarn}`
      : "四阶段完成。硬刷新 preview-glb；局改请关自动连跑。墙面须跟参考明度；场地构件见 site-*。";
    gateFailed = false;
  }
  if (siteContextSoftWarn && materialTodo) {
    hint = `${hint} ${siteContextSoftWarn}`;
  }

  // If agent already declared a higher pass but gates fail, pin preview to nextPass.
  if (sculptPass && nextPass && blenderPassAtLeast(sculptPass, nextPass)) {
    previewPass = nextPass;
  } else if (sculptPass && !gateFailed) {
    previewPass = "material-pass";
  } else if (sculptPass && blockoutTodo) {
    previewPass = "blockout";
  }

  return {
    modelingBackend: "blender",
    sculptPass,
    scriptPath: "scripts/build_scene.py",
    scriptExists,
    glbExists,
    isStub,
    hasPodium,
    hasTower,
    hasStructuralDetail,
    hasBooleanCut,
    hasStructuralVoidCraft: scriptHasVoidCraft,
    voidIntegrityFail,
    voidIntegrityReason:
      voidIntegrityFail || voidIntegritySoftWarn ? voidIntegrityReason : "",
    voidIntegritySoftWarn,
    hasFormFacades,
    facadeCount,
    hasMaterialMaps,
    materialHungCount,
    assetsMapsOnDisk,
    assetPngCount: assetPngs.length,
    hasStructuralPartsManifest,
    blockoutTodo,
    blockoutLikenessOk: likenessOkForReport,
    blockoutLikenessReasons: likenessReasonsForReport,
    blockoutLikenessFixHints: likenessHintsForReport,
    needsStructuralWork,
    structuralTodo,
    formTodo,
    materialTodo,
    floorTodo,
    hasGroundFloor,
    templateDefaultEnvelope: stillScaffoldEnvelope,
    emptyScene,
    envelope,
    gateFailed,
    nextPass,
    previewPass,
    previewUrl: blenderPreviewRelUrl(params.userId, params.caseName),
    statusLabel,
    hint,
    objectNames,
    evidenceElevations,
    missingEvidenceElevations: missingEvidenceElevList,
    missingEvidenceMaps: missingEvidenceMapList,
    blockoutMultiViewOk: likeness.multiViewOk !== false,
    blockoutMultiViewIssues: likeness.multiViewIssues || [],
    needsStageReview,
    stageReviewPending,
    stageReviewFailed,
    stageReviewIssues,
    stageReviewFix,
    stageFingerprints,
    pipelineStages,
  };
}

/** Persist inspect → reviews/pipeline-status.json（验收后必须写，避免磁盘标签落后于实况）. */
export function writeBlenderPipelineStatus(
  caseDir: string,
  inspect: BlenderInspect,
): void {
  const reviews = path.join(caseDir, "reviews");
  fs.mkdirSync(reviews, { recursive: true });
  const doc = {
    schema: "img2thingjs.pipeline-status.v1",
    backend: "blender",
    currentPass: inspect.previewPass,
    nextPass: inspect.nextPass,
    gateFailed: inspect.gateFailed,
    statusLabel: inspect.statusLabel,
    updatedAt: new Date().toISOString(),
    todos: {
      blockout: inspect.blockoutTodo,
      structural: inspect.needsStructuralWork,
      form: inspect.formTodo,
      material: inspect.materialTodo,
    },
  };
  fs.writeFileSync(
    path.join(reviews, "pipeline-status.json"),
    `${JSON.stringify(doc, null, 2)}\n`,
    "utf8",
  );
  // Record the gate-achieved pass, not the agent's self-declared SCULPT_PASS leap.
  const recordedPass = inspect.gateFailed
    ? inspect.nextPass || inspect.previewPass
    : inspect.previewPass || inspect.sculptPass || "material-pass";
  fs.writeFileSync(
    path.join(reviews, "sculpt-pass.json"),
    `${JSON.stringify(
      {
        schema: "img2thingjs.sculpt-pass.v1",
        backend: "blender",
        sculptPass: recordedPass,
        scriptClaimedPass: inspect.sculptPass,
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

/**
 * After Agent writes scripts/build_scene.py: run Blender CLI + re-inspect.
 */
export async function afterBlenderScriptWrite(params: {
  caseDir: string;
  userId: string;
  caseName: string;
  blenderExe?: string | null;
  localPatch?: boolean;
}): Promise<
  BlenderInspect & {
    build: BlenderBuildResult | null;
    buildError?: string;
  }
> {
  const caseDir = path.resolve(params.caseDir);
  syncBlenderPreviewHtml(caseDir);
  let build: BlenderBuildResult | null = null;
  let buildError: string | undefined;
  if (!params.localPatch) {
    try {
      build = await runBlenderCaseBuild({
        caseDir,
        blenderExe: params.blenderExe,
      });
      if (!build.ok) {
        buildError = `Blender 失败 exit=${build.exitCode}: ${(build.stderr || build.stdout).slice(-800)}`;
      }
    } catch (err) {
      buildError = err instanceof Error ? err.message : String(err);
    }
    // Blockout silhouette score only while still in blockout.
    // Re-scoring after structural/form/material often tanks edgeOverlap and
    // used to yank the pipeline back to clay — phase lock forbids that.
    const scriptPathAfter = path.join(caseDir, "scripts", "build_scene.py");
    const claimedAfter = fs.existsSync(scriptPathAfter)
      ? parseBlenderSculptPass(fs.readFileSync(scriptPathAfter, "utf8"))
      : null;
    const pastBlockoutWrite = blenderPassAtLeast(
      claimedAfter,
      "structural-pass",
    );
    if (build?.ok && !pastBlockoutWrite) {
      try {
        await scoreBlenderBlockoutLikeness({ caseDir });
      } catch {
        /* likeness best-effort; inspect will show missing/fail */
      }
    }
  }

  const inspect = inspectBlenderCase({
    caseDir,
    userId: params.userId,
    caseName: params.caseName,
  });
  if (params.localPatch) {
    inspect.gateFailed = false;
    inspect.nextPass = null;
    inspect.hint =
      "局改已写入（未跑连跑 build / 不推进档位）。请用户刷新 GLB 预览；禁止 continue 整段重拆。";
    inspect.statusLabel = "Blender · 局改";
    writeBlenderPipelineStatus(caseDir, inspect);
    return { ...inspect, build: null };
  }

  const scriptPathForCli = path.join(caseDir, "scripts", "build_scene.py");
  const scriptMtimeMs = fs.existsSync(scriptPathForCli)
    ? fs.statSync(scriptPathForCli).mtimeMs
    : Date.now();
  const cliOk = !buildError && Boolean(build?.ok);
  writeBlenderCliStatus(caseDir, {
    ok: cliOk,
    error: buildError,
    scriptMtimeMs,
  });
  if (cliOk) {
    try {
      saveLastGoodBuildScene(caseDir);
    } catch {
      /* last-good best-effort */
    }
  }

  let outInspect = inspect;
  if (buildError) {
    const syntaxHit = detectScriptSyntaxFromCliError(buildError);
    const principledHint =
      /Principled BSDF|BSDF_PRINCIPLED|NoneType.*inputs|nodes\.get/i.test(
        buildError,
      )
        ? "根因多为 nodes.get('Principled BSDF')：改用 geom_ops.load_image_mat 或 n.type=='BSDF_PRINCIPLED'。"
        : "";
    const syntaxHint = syntaxHit.hit
      ? `根因=脚本语法（${syntaxHit.kind}）：先修缩进/括号或等系统回滚 last-good；禁止当 CLI 超时去剥 Cycles。`
      : "";
    const failHint = `脚本已保存但 CLI 失败：${buildError.slice(0, 220)}。${syntaxHint || principledHint}禁止跳 material；先修/简化 scripts/build_scene.py 再写并等 build 成功。`;
    // Re-inspect after CLI status so formTodo stays true (no force material).
    outInspect = inspectBlenderCase({
      caseDir,
      userId: params.userId,
      caseName: params.caseName,
    });
    outInspect.gateFailed = true;
    outInspect.hint = failHint;
    outInspect.statusLabel = syntaxHit.hit
      ? "Blender · 脚本语法错误"
      : "Blender · CLI 失败";
  }
  writeBlenderPipelineStatus(caseDir, outInspect);
  return { ...outInspect, build, buildError };
}

export function blenderMandatorySteps(
  inspect: BlenderInspect,
  caseDirPath?: string,
): {
  autoPipeline: boolean;
  mustWriteScript: boolean;
  forbidden: string[];
  steps: string[];
  hint: string;
} {
  const elevs = inspect.evidenceElevations || [];
  const multiView = elevs.length >= 2;
  if (caseDirPath && isEquipmentCase(caseDirPath)) {
    const parts = readEquipmentPartsFromDir(caseDirPath);
    const hasParts =
      Boolean(parts) &&
      ((parts?.primaryList.length || 0) > 0 ||
        (parts?.midList.length || 0) > 0);
    return equipmentMandatorySteps({
      hint: inspect.hint,
      hasPartsManifest: hasParts,
      blockoutTodo: inspect.blockoutTodo,
      needsStructuralWork: inspect.needsStructuralWork,
      formTodo: inspect.formTodo,
      materialTodo: inspect.materialTodo,
      needsStageReview: inspect.needsStageReview,
      family: parts?.family || "generic",
    });
  }
  return {
    autoPipeline: true,
    mustWriteScript:
      inspect.blockoutTodo ||
      inspect.needsStructuralWork ||
      inspect.formTodo ||
      inspect.materialTodo ||
      inspect.needsStageReview,
    forbidden: [
      "load_skill(img2thingjs) / write createThingModel.js",
      "capture_img2thingjs_preview（ThingJS Playwright）",
      "用深色盒子冒充真挖空",
      "一次写完四档却仍是粗盒 stub",
      "reference.png 直链当贴图",
      "只改 SCULPT_PASS 字符串不改几何",
      "为过门禁在墙面贴 facade-*/cue-* 平板假窗",
      "只做参考朝向那一面、背面/侧面留白墙",
      "单图只做正面不管背面 / 正面有戏背面空壳（须推理并在本阶段还原背面）",
      "多视角时只摹对齐视口/第一张做成薄板（须按 left/right 定进深）",
      "单图时空想侧翼/灌多视角进深话术，却不锁左图高宽比",
      "街景透视建成台阶/细条/同尺寸克隆排屋——须同檐口同尺度，且先还原连续/转角轮廓",
      "俯视转角参考却拍成薄板侧影/针状（须加厚 D + 相机同视角）",
      "IoU 已崩仍只拧 aspect/scale 或堆无关 podium",
      "体块/结构给 mass-* 全局 Bevel 倒角（须横平竖直直角盒）",
      "已过 structural/form/material 后因剪影复检倒回 blockout（档位锁死，禁止倒车）",
      "硬门禁过后跳过 review_img2blender_stage 直接进下一档",
      "死循环时空转 inspect；须先 unstick_img2blender_case",
    ],
    steps: [
      "load_skill(img2blender)",
      "continue_img2blender_case → 看 Todo（含 evidenceElevations / blockoutMultiViewOk / needsStageReview）",
      multiView
        ? `体块：多视角平等（${elevs.join("+")}）— 正/背定宽、左/右定进深；多栋默认同檐口；mass-* 直角盒禁止 Bevel；write build_scene.py`
        : "体块（单图）：透视消解＝同檐口+同尺度；禁台阶/细条/克隆排屋；先连续或贴边分段；write build_scene.py",
      multiView
        ? "写后自动 CLI → model.glb + blender-preview + 多视角体块门禁"
        : "写后自动 CLI → model.glb + blender-preview + 剪影评分（objectness/高宽比/edge）",
      "体块/结构/造型/材质硬门禁过 → review_img2blender_stage 粗验通过才放行（硬过≠放行）",
      multiView
        ? "结构/造型按各向证据图开洞；材质分面覆盖各证据视角；derive 可选"
        : "结构/造型（单图）：正面按图 + AI 推理背面并在本阶段还原（壳/洞/Fitout/区）；禁止只做正面；材质自绘挂图",
      `本案阶段=${pipelineStagesLabel(inspect.pipelineStages)}（未启用档跳过，勿写对应 SCULPT_PASS）`,
      "验收：只看 top+两转角；单图须还原未见侧；单角有戏对侧空 = fail",
      "卡住/同 hint 空转 → unstick_img2blender_case 再按 fixPlan write",
      "禁止 createThingModel.js / capture_img2thingjs_preview / load_skill(img2thingjs)",
    ],
    hint: inspect.hint,
  };
}

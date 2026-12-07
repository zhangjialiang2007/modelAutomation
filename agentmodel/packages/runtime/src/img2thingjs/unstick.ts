/**
 * Deadlock / unstick Agent — diagnose why img2blender continue cannot advance,
 * write a concrete fixPlan, never forge gate-pass JSON.
 *
 * Strengthened: earlier detection of CLI timeout / material hang spin /
 * duplicate material blocks; concrete mechanical fixPlans.
 */
import fs from "node:fs";
import path from "node:path";
import {
  detectBrokenMaterialHang,
  scriptHasValidMaterialHang,
  scriptNeedsMechanicalMaterialHang,
  type BlenderInspect,
} from "./blender";
import {
  ensureFitoutBriefOnDisk,
  FORM_FITOUT_LOCK_FIX,
  loadFitoutBrief,
  resolveFitoutBrief,
  scriptHasFitoutInteriorCraft,
  scriptHasGlazedApertureSkin,
  scriptLooksDisorderlyInteriorFitout,
  scriptLooksFlushGlazedSkin,
} from "./fitoutBrief";
import {
  countBooleanDifferenceSites,
  countEffectiveBooleanMeasurements,
  reconcileBooleanCutCount,
} from "./structuralVoid";
import {
  modelingDetailPolicy,
  readModelingDetailFromDir,
} from "./modelingDetail";
import { loadStageReview } from "./stageReview";
import {
  bumpScriptSculptPassToForm,
  isStructuralBestEffortReview,
} from "./structuralBestEffort";
import {
  detectScriptSyntaxIssue,
  tryMechanicalScriptSyntaxRepair,
} from "./scriptSyntax";
import {
  isEquipmentCase,
  readEquipmentFamilyFromDir,
  readEquipmentPartsFromDir,
} from "./equipmentMode";
import { assessEquipmentScriptGate } from "./equipmentFamilies";

export const UNSTICK_SCHEMA = "img2blender.unstick-diagnosis.v1" as const;
export const UNSTICK_REL = "reviews/unstick-diagnosis.json";

export type UnstickRootCause =
  | "false_gate"
  | "boolean_probe_undercount"
  | "missing_fitout_brief"
  | "wrong_pass"
  | "no_write"
  | "material_hung"
  | "cli_timeout"
  | "script_syntax"
  | "spin_loop"
  | "missing_boolean_bake"
  | "void_integrity"
  | "wrong_primitive"
  | "wrap_incomplete"
  | "proportion"
  | "mass_assembly"
  | "form_fitout_quality"
  | "equipment_detail"
  | "advance_form"
  | "unknown";

export type UnstickDiagnosisV1 = {
  schema: typeof UNSTICK_SCHEMA | string;
  case: string;
  rootCause: UnstickRootCause;
  evidence: string[];
  fixPlan: string[];
  fingerprint: string;
  diagnosedAt: string;
  /** Mechanical class → force write next; geometric → plan only. */
  forceWrite: boolean;
  forbid: string[];
  /** System already patched a known mechanical hang (e.g. bad load_image_mat). */
  autoPatched?: boolean;
  autoPatchDetail?: string;
};

export function unstickFullPath(caseDirPath: string): string {
  return path.join(caseDirPath, ...UNSTICK_REL.split("/"));
}

export function loadUnstickDiagnosis(
  caseDirPath: string,
): UnstickDiagnosisV1 | null {
  const full = unstickFullPath(caseDirPath);
  if (!fs.existsSync(full)) return null;
  try {
    return JSON.parse(fs.readFileSync(full, "utf8")) as UnstickDiagnosisV1;
  } catch {
    return null;
  }
}

export function saveUnstickDiagnosis(
  caseDirPath: string,
  doc: UnstickDiagnosisV1,
): string {
  const full = unstickFullPath(caseDirPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
  return UNSTICK_REL;
}

export function computeUnstickFingerprint(params: {
  hint: string;
  nextPass: string | null;
  scriptMtimeMs: number;
  booleanCutCount?: number;
  materialHungCount?: number;
  assetPngCount?: number;
  cliOk?: boolean | null;
  cliError?: string | null;
}): string {
  const hintKey = String(params.hint || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120)
    .toLowerCase();
  const cliKey = params.cliOk === false
    ? `cli0:${String(params.cliError || "fail")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 40)
        .toLowerCase()}`
    : params.cliOk === true
      ? "cli1"
      : "cli?";
  return [
    `p${params.nextPass || "done"}`,
    `t${Math.floor(params.scriptMtimeMs || 0)}`,
    `b${params.booleanCutCount ?? 0}`,
    `h${params.materialHungCount ?? 0}`,
    `a${params.assetPngCount ?? 0}`,
    cliKey,
    `k${hintKey}`,
  ].join("|");
}

/** Same stuck fingerprint already diagnosed once → do not unstick again. */
export function alreadyUnstuckSameFingerprint(
  caseDirPath: string,
  fingerprint: string,
): boolean {
  const prev = loadUnstickDiagnosis(caseDirPath);
  return Boolean(prev && prev.fingerprint === fingerprint);
}

/**
 * Allow another unstick when the stuck *class* changes (phase / CLI fail),
 * even if this session already injected once for an earlier phase.
 * Exact same fingerprint still blocked.
 */
export function shouldAllowAnotherUnstick(params: {
  caseDir: string;
  fingerprint: string;
  nextPass: string | null;
  cliOk: boolean | null;
}): boolean {
  if (alreadyUnstuckSameFingerprint(params.caseDir, params.fingerprint)) {
    return false;
  }
  const prev = loadUnstickDiagnosis(params.caseDir);
  if (!prev) return true;
  const prevPass = (prev.fingerprint.match(/^p([^|]+)/) || [])[1] || "";
  const curPass = String(params.nextPass || "done");
  if (prevPass !== curPass) return true;
  const prevCliFail = /\|cli0:/.test(prev.fingerprint);
  const curCliFail = params.cliOk === false;
  if (!prevCliFail && curCliFail) return true;
  // Same phase + same CLI class: do not spam every script mtime tick.
  return false;
}

/** Lines that make headless CLI hang or crash (preview is system screenshots). */
const HEAVY_RENDER_LINE_RE =
  /(?:cycles\.samples|cycles\.device|cycles\.max_bounces|cycles\.use_|render\.engine\s*=\s*['"]CYCLES['"]|bpy\.ops\.render\.render|scene\.render\.filepath|scene\.render\.resolution_|view_layer\.cycles)/i;

function stripHeavyRenderFromScript(script: string): string {
  const kept = String(script || "")
    .split(/\r?\n/)
    .filter((line) => !HEAVY_RENDER_LINE_RE.test(line));
  return kept.join("\n").replace(/\n{3,}/g, "\n\n");
}

/**
 * Mechanical: strip Cycles / ops.render from build_scene.py (no assets required).
 * Call on cli_timeout so repair does not wait for the main LLM.
 */
export function tryMechanicalStripHeavyRender(caseDirPath: string): {
  patched: boolean;
  detail: string;
} {
  const scriptPath = path.join(caseDirPath, "scripts", "build_scene.py");
  if (!fs.existsSync(scriptPath)) {
    return { patched: false, detail: "缺 build_scene.py" };
  }
  const original = fs.readFileSync(scriptPath, "utf8");
  if (!scriptHasHeavyRender(original) && !HEAVY_RENDER_LINE_RE.test(original)) {
    return { patched: false, detail: "无重渲染段" };
  }
  const next = stripHeavyRenderFromScript(original);
  if (next === original) {
    return { patched: false, detail: "重渲染剥离无差异" };
  }
  fs.writeFileSync(scriptPath, next.endsWith("\n") ? next : `${next}\n`, "utf8");
  return {
    patched: true,
    detail: "已机械删除 CYCLES / cycles.* / bpy.ops.render.render 等重渲染行",
  };
}

function buildMechanicalMaterialHangBlock(pngNames: string[]): string {
  const facadeSides = ["front", "right", "rear", "left"].filter((s) =>
    pngNames.some((n) => n.toLowerCase() === `facade-${s}.png`),
  );
  const sideList =
    facadeSides.length >= 2
      ? facadeSides.map((s) => `'${s}'`).join(", ")
      : null;
  const fallbackPngs = pngNames.slice(0, 4);
  const pathsExpr = sideList
    ? `[(side, str(ROOT/'assets'/('facade-'+side+'.png'))) for side in (${sideList})]`
    : `[('s'+str(i), str(ROOT/'assets'/name)) for i, name in enumerate(${JSON.stringify(fallbackPngs)})]`;

  // Self-contained world UV (does not require new geom_ops helpers on old cases).
  return `SCULPT_PASS = 'material-pass'
# no-site: closeup
# [unstick-auto] world-UV hang: shared main-mass envelope (not per-object local AABB)
import sys
from mathutils import Vector
sys.path.insert(0, str(ROOT/'scripts'))
import geom_ops
_paths = ${pathsExpr}
_mats = []
for _side, _path in _paths:
    _mats.append(geom_ops.load_image_mat(bpy, 'paint-'+_side, _path, (0.45, 0.45, 0.48, 1.0)))
_masses = [o for o in bpy.data.objects if o.type == 'MESH' and o.name.startswith('mass-')]
if not _masses:
    raise RuntimeError('unstick-auto: no mass-* to hang maps')
_annex_keys = ('hall','wing','canopy','annex','garage','colonade','colonnade','stair','ramp')
_mains = [o for o in _masses if not any(k in o.name.lower() for k in _annex_keys)] or list(_masses)
_xs,_ys,_zs=[],[],[]
for _o in _mains:
    for _c in _o.bound_box:
        _p=_o.matrix_world @ Vector(_c)
        _xs.append(_p.x); _ys.append(_p.y); _zs.append(_p.z)
_min_x, _max_x = (min(_xs), max(_xs)) if _xs else (-14.0, 14.0)
_min_y, _max_y = (min(_ys), max(_ys)) if _ys else (-11.0, 11.0)
_min_z, _max_z = (min(_zs), max(_zs)) if _zs else (0.0, 80.0)
_span_x=max(_max_x-_min_x,1e-3); _span_y=max(_max_y-_min_y,1e-3); _span_z=max(_max_z-_min_z,1e-3)
_plain = geom_ops.ensure_mat(bpy, 'paint-annex-plain', (0.72, 0.73, 0.74, 1.0))
for _mass in _masses:
    _name=str(_mass.name).lower()
    if any(k in _name for k in _annex_keys):
        _mass.data.materials.clear(); _mass.data.materials.append(_plain); continue
    _mesh=_mass.data
    _uv=_mesh.uv_layers.get('FacadeUV') or _mesh.uv_layers.new(name='FacadeUV')
    _uv.active_render=True
    _mesh.materials.clear(); _slots=[]
    for _mat in _mats:
        _mesh.materials.append(_mat); _slots.append(len(_mesh.materials)-1)
    _mw=_mass.matrix_world
    for _face in _mesh.polygons:
        _n=(_mw.to_3x3() @ _face.normal).normalized()
        _si=(0 if _n.y<0 else 2) if abs(_n.y)>=abs(_n.x) else (1 if _n.x>0 else 3)
        _face.material_index=_slots[min(_si,len(_slots)-1)]
        for _li in _face.loop_indices:
            _v=_mw @ _mesh.vertices[_mesh.loops[_li].vertex_index].co
            _u=[(_v.x-_min_x)/_span_x,(_v.y-_min_y)/_span_y,(_max_x-_v.x)/_span_x,(_max_y-_v.y)/_span_y][_si]
            _uv.data[_li].uv=(_u, (_v.z-_min_z)/_span_z)
`;
}

/**
 * Mechanical material hang (generic):
 * - stacked / kwargs antipatterns → replace hang block
 * - assets ready but no valid load_image_mat → append standard hang on all mass-*
 * - strip Cycles/ops.render that keep CLI grey
 */
export function tryMechanicalMaterialHangRepair(
  caseDirPath: string,
  opts?: { materialHungCount?: number },
): {
  patched: boolean;
  detail: string;
} {
  const scriptPath = path.join(caseDirPath, "scripts", "build_scene.py");
  if (!fs.existsSync(scriptPath)) {
    return { patched: false, detail: "缺 build_scene.py" };
  }
  const original = fs.readFileSync(scriptPath, "utf8");
  const assetsDir = path.join(caseDirPath, "assets");
  const pngs = fs.existsSync(assetsDir)
    ? fs.readdirSync(assetsDir).filter((f) => /\.png$/i.test(f))
    : [];
  if (pngs.length < 2) {
    return { patched: false, detail: "assets 不足，无法机械挂图" };
  }
  const need = scriptNeedsMechanicalMaterialHang({
    scriptContent: original,
    assetPngCount: pngs.length,
    materialHungCount: opts?.materialHungCount,
  });
  if (!need.needed) {
    return { patched: false, detail: "无需机械挂图" };
  }

  let body = stripHeavyRenderFromScript(original);
  // Drop prior material-pass segments (keep geometry before first material-pass).
  const matMarks = [
    ...body.matchAll(/SCULPT_PASS\s*=\s*['"]material-pass['"]/gi),
  ];
  if (matMarks.length) {
    const first = matMarks[0];
    const idx = first.index ?? 0;
    const sceneIdx = body.indexOf("scene = bpy.context.scene", idx);
    if (sceneIdx > idx) {
      body = body.slice(0, idx) + body.slice(sceneIdx);
    } else {
      body = body.slice(0, idx);
    }
  }
  body = body.replace(/\s+$/g, "\n");
  if (!/scene\s*=\s*bpy\.context\.scene/.test(body)) {
    body += "\nscene = bpy.context.scene\n";
  }
  const hang = buildMechanicalMaterialHangBlock(pngs);
  const sceneAt = body.lastIndexOf("scene = bpy.context.scene");
  const next =
    sceneAt >= 0
      ? body.slice(0, sceneAt) + hang + "\n" + body.slice(sceneAt)
      : body + "\n" + hang + "\nscene = bpy.context.scene\n";

  if (next === original) {
    return { patched: false, detail: "机械挂图未产生差异" };
  }
  fs.writeFileSync(scriptPath, next, "utf8");
  const mode = scriptHasValidMaterialHang(original)
    ? "已替换损坏/叠段挂图"
    : "已补写标准 material-pass 挂图";
  return {
    patched: true,
    detail: `${mode}→全部 mass-* + load_image_mat(bpy,...)（assets=${pngs.length}）；已删 Cycles/render`,
  };
}

function readScriptFull(caseDirPath: string, maxChars = 120_000): string {
  const script = path.join(caseDirPath, "scripts", "build_scene.py");
  if (!fs.existsSync(script)) return "";
  try {
    return fs.readFileSync(script, "utf8").slice(0, maxChars);
  } catch {
    return "";
  }
}

function scriptMtimeMs(caseDirPath: string): number {
  const script = path.join(caseDirPath, "scripts", "build_scene.py");
  if (!fs.existsSync(script)) return 0;
  try {
    return fs.statSync(script).mtimeMs;
  } catch {
    return 0;
  }
}

export type BlenderCliStatus = {
  ok: boolean | null;
  error: string;
  timedOut: boolean;
};

export function readBlenderCliStatus(caseDirPath: string): BlenderCliStatus {
  const full = path.join(caseDirPath, "reviews", "blender-cli.json");
  if (!fs.existsSync(full)) {
    return { ok: null, error: "", timedOut: false };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as {
      ok?: boolean;
      error?: string;
    };
    const error = String(raw.error || "");
    const timedOut = /超时|timeout/i.test(error);
    return {
      ok: typeof raw.ok === "boolean" ? raw.ok : null,
      error,
      timedOut,
    };
  } catch {
    return { ok: null, error: "", timedOut: false };
  }
}

function countMaterialHangBlocks(script: string): number {
  const re =
    /SCULPT_PASS\s*=\s*['"]material-pass['"]|images\.load\s*\(|load_image_mat\s*\(|ShaderNodeTexImage/gi;
  return (script.match(re) || []).length;
}

function scriptHasHeavyRender(script: string): boolean {
  return HEAVY_RENDER_LINE_RE.test(script || "");
}

/**
 * CLI timeout / fail repair: always strip heavy render; if assets ready and hang
 * broken/missing/duplicated, also run material hang mechanical repair.
 */
export function tryMechanicalCliTimeoutRepair(
  caseDirPath: string,
  opts?: { materialHungCount?: number },
): { patched: boolean; detail: string } {
  const parts: string[] = [];
  const strip = tryMechanicalStripHeavyRender(caseDirPath);
  if (strip.patched) parts.push(strip.detail);

  const scriptPath = path.join(caseDirPath, "scripts", "build_scene.py");
  const script = fs.existsSync(scriptPath)
    ? fs.readFileSync(scriptPath, "utf8")
    : "";
  const assetsDir = path.join(caseDirPath, "assets");
  const pngs = fs.existsSync(assetsDir)
    ? fs.readdirSync(assetsDir).filter((f) => /\.png$/i.test(f))
    : [];
  const hangBlocks = countMaterialHangBlocks(script);
  if (pngs.length >= 2 && hangBlocks >= 4) {
    const hang = tryMechanicalMaterialHangRepair(caseDirPath, opts);
    if (hang.patched) parts.push(hang.detail);
  } else if (pngs.length >= 2) {
    const need = scriptNeedsMechanicalMaterialHang({
      scriptContent: script,
      assetPngCount: pngs.length,
      materialHungCount: opts?.materialHungCount,
    });
    if (need.needed) {
      const hang = tryMechanicalMaterialHangRepair(caseDirPath, opts);
      if (hang.patched) parts.push(hang.detail);
    }
  }

  return {
    patched: parts.length > 0,
    detail: parts.join("；") || "无可机械修补项",
  };
}

/**
 * Early intervene when mechanical spin is obvious — don't wait for nudge budget.
 * Call from loop after ≥2 force-nudges or when CLI just timed out on material.
 */
export function shouldEarlyUnstick(params: {
  inspect: BlenderInspect;
  caseDir: string;
  phaseAdvanceNudges: number;
}): boolean {
  const { inspect, caseDir, phaseAdvanceNudges } = params;
  const hung = inspect.materialHungCount ?? 0;
  const assets = inspect.assetPngCount ?? 0;
  const cli = readBlenderCliStatus(caseDir);
  if (cli.timedOut || cli.ok === false) {
    if (inspect.materialTodo || /CLI 失败|超时/i.test(inspect.statusLabel || "")) {
      return true;
    }
  }
  if (inspect.materialTodo && assets >= 2 && hung < 1 && phaseAdvanceNudges >= 2) {
    return true;
  }
  // Review failed but agent keeps re-reviewing without fixing geometry.
  if (inspect.stageReviewFailed && phaseAdvanceNudges >= 2) {
    return true;
  }
  if (
    phaseAdvanceNudges >= 3 &&
    (inspect.blockoutTodo ||
      inspect.needsStructuralWork ||
      inspect.formTodo ||
      inspect.materialTodo ||
      inspect.needsStageReview)
  ) {
    return true;
  }
  return false;
}

export function diagnoseUnstick(params: {
  caseName: string;
  caseDir: string;
  inspect: BlenderInspect;
  recentFingerprint?: string;
}): UnstickDiagnosisV1 {
  const { inspect, caseDir, caseName } = params;
  const script = readScriptFull(caseDir);
  const mtime = scriptMtimeMs(caseDir);
  const cli = readBlenderCliStatus(caseDir);
  const evidence: string[] = [];
  const fixPlan: string[] = [];
  const forbid = [
    "禁止伪造 stage-review / likeness / sculpt-pass 过关 JSON",
    "禁止弱化硬门禁",
    "禁止整文件瞎重写无关 mass 外包络（除非 rootCause=proportion）",
    "禁止在 build_scene.py 末尾加 Cycles/ops.render（预览由系统 CLI 截图）",
  ];

  let rootCause: UnstickRootCause = "unknown";
  let forceWrite = true;

  const hint = String(inspect.hint || "");
  const hung = inspect.materialHungCount ?? 0;
  const assets = inspect.assetPngCount ?? 0;
  const hangBlocks = countMaterialHangBlocks(script);
  const heavyRender = scriptHasHeavyRender(script);
  const syntaxIssue = detectScriptSyntaxIssue({
    cliError: cli.error,
    // Only local-parse when CLI already failed — avoid extra python spawn on healthy cases.
    script: cli.ok === false ? script : undefined,
  });

  // 0) Script syntax (IndentationError/SyntaxError) — must beat cli_timeout mislabel.
  if (cli.ok === false && syntaxIssue.hit) {
    rootCause = "script_syntax";
    evidence.push(`blender-cli: ok=${cli.ok} ${cli.error.slice(0, 160) || "fail"}`);
    evidence.push(`脚本语法根因：${syntaxIssue.message}`);
    if (!syntaxIssue.fromCli) {
      evidence.push("本地 ast.parse 亦失败（CLI 摘要可能截断）");
    }
    fixPlan.push(
      "优先：若系统已回滚 last-good，立刻 run_img2blender_build / 等 CLI 成功，勿再整文件重写",
      "否则：read_img2blender_file 定位 IndentationError/SyntaxError 行，用 old_string/new_string 只修缩进/缺括号",
      "禁止整文件瞎重写；禁止用剥 Cycles 冒充修语法；写后须语法通过再挂图",
    );
  } else if (
    // 1) CLI timeout / fail while material assets ready — top priority (recent spin).
    (cli.timedOut || cli.ok === false) &&
    (inspect.materialTodo || assets >= 2) &&
    hung < 1
  ) {
    rootCause = "cli_timeout";
    evidence.push(`blender-cli: ok=${cli.ok} ${cli.error.slice(0, 120) || "fail"}`);
    evidence.push(`assets=${assets} hung=${hung}`);
    if (heavyRender) evidence.push("脚本含 Cycles / bpy.ops.render.render");
    if (hangBlocks >= 4) evidence.push(`材质挂图相关语句约 ${hangBlocks} 处（疑似重复粘贴）`);
    const loadMatSig =
      /load_image_mat.*missing.*(?:bpy|fallback_rgba)|TypeError:\s*load_image_mat/i.test(
        cli.error,
      ) || /inspect\.signature/i.test(script);
    if (loadMatSig) {
      evidence.push("load_image_mat 调用签名错误或 inspect.signature/**kwargs 漏参");
      fixPlan.push(
        "删掉所有重复的 material-pass 挂图段，只留一段",
        "正确调用：geom_ops.load_image_mat(bpy, 'paint-front', path, (0.45,0.45,0.48,1))（四个位置参数缺一不可）",
        "禁止 inspect.signature + **kwargs；禁止再叠写一段挂图",
        "写后等 CLI 成功再 review_img2blender_stage(stage=material)",
      );
    } else {
      fixPlan.push(
        "patch build_scene.py：删除末尾 CYCLES / cycles.samples / bpy.ops.render.render / 自建相机灯光渲染段",
        "材质挂载只保留一段：SCULPT_PASS='material-pass' + images.load/load_image_mat 挂 ./assets/facade-*.png 到 mass-*（禁止重复粘贴两段相同挂图）",
        "用 n.type=='BSDF_PRINCIPLED'；禁止 nodes.get('Principled BSDF')",
        "写后等 CLI 成功；超时禁止再堆细部/再 paint",
      );
    }
  } else if (inspect.materialTodo && assets >= 2 && hung < 1) {
    rootCause = "material_hung";
    evidence.push(`assets=${assets} hung=${hung}`);
    evidence.push("hint: mesh 未挂 Image Texture");
    if (heavyRender) {
      evidence.push("脚本含 Cycles 渲染（易导致 CLI 超时→hung 永不更新）");
      fixPlan.push("先删掉脚本末尾 Cycles/render，再挂图");
    }
    if (hangBlocks >= 4) {
      evidence.push(`挂图语句过多(${hangBlocks})，可能重复段导致超时`);
      fixPlan.push("删掉重复的 material-pass 挂图段，只留一段");
    }
    fixPlan.push(
      "patch scripts/build_scene.py：SCULPT_PASS='material-pass'",
      "用 geom_ops.load_image_mat 或 n.type=='BSDF_PRINCIPLED' 挂 ./assets/*.png 到 mass-*",
      "禁止 nodes.get('Principled BSDF')；禁止再空转 paint；禁止末尾 render",
    );
  } else if (
    // Structural already released — stop void_integrity / structural spin; advance form.
    Boolean(loadStageReview(caseDir, "structural")?.pass) &&
    !inspect.blockoutTodo &&
    !inspect.materialTodo &&
    (isStructuralBestEffortReview(loadStageReview(caseDir, "structural")) ||
      inspect.voidIntegrityFail) &&
    (inspect.needsStructuralWork ||
      inspect.nextPass === "structural-pass" ||
      /结构/.test(String(inspect.statusLabel || "")) ||
      /SCULPT_PASS\s*=\s*['"]structural-pass['"]/i.test(script))
  ) {
    const st = loadStageReview(caseDir, "structural");
    const bumped = bumpScriptSculptPassToForm(caseDir);
    rootCause = "advance_form";
    forceWrite = true;
    evidence.push(
      st && isStructuralBestEffortReview(st)
        ? "结构已 bestEffort 放行：禁止再按细核打回 structural"
        : "结构验收已 pass：应推进造型，禁止空转结构",
    );
    evidence.push(`statusLabel=${inspect.statusLabel}`);
    if (inspect.voidIntegrityFail) {
      evidence.push(
        `细核仍红但不阻断放行：${(inspect.voidIntegrityReason || "").slice(0, 120)}`,
      );
    }
    if (bumped) evidence.push("已机械把 SCULPT_PASS 提升为 form-refinement");
    forbid.push(
      "结构已放行 → 禁止再 write structural-pass / 禁止重捏主空 / 禁止改 VOID_*",
    );
    fixPlan.push(
      "立刻 write_img2blender_scene：SCULPT_PASS='form-refinement'（口内 Fitout / 立面细部）",
      "按 FORM_SUBSTAGE 分批；写后 review_img2blender_stage(stage=form)",
      "禁止再 unstick 成 void_integrity 回结构",
    );
  } else if (
    inspect.needsStructuralWork &&
    (/换原语|VOID_PRIMITIVE|局部 Boolean|塑形原语|requireRebuild|displace/i.test(
      hint,
    ) ||
      /换原语|局部 Boolean|塑形原语/.test(
        [...(inspect.stageReviewIssues || []), ...(inspect.stageReviewFix || [])].join(
          " ",
        ),
      ))
  ) {
    rootCause = "wrong_primitive";
    forceWrite = true;
    evidence.push(hint.slice(0, 220));
    evidence.push(...(inspect.stageReviewIssues || []).slice(0, 2));
    fixPlan.push(
      "写入 VOID_ORGANIZATION + VOID_PRIMITIVE='displace'（或与组织匹配的原语）",
      "删除局部多段 Boolean；对照参考列折点 knots→place_band_knots→push_band 整段重捏",
      "禁止均匀 densify 堆无关中点；禁止只动角点；Void 先于 Fitout；改完再 review",
    );
  } else if (
    inspect.needsStructuralWork &&
    (inspect.voidIntegrityFail ||
      /体积完整性|细核|碎成|叠刀|叠切|连通域/i.test(hint))
  ) {
    rootCause = "void_integrity";
    forceWrite = true;
    evidence.push(hint.slice(0, 220));
    if (inspect.voidIntegrityReason) evidence.push(inspect.voidIntegrityReason);
    fixPlan.push(
      "从干净主量整段重捏主结构空：先对照参考归纳主空如何组织，再选原语并写入 VOID_* 声明",
      "连续凹带→geom_ops.inset_faces / push_band 或环切推面；局部洞→Boolean；整层退台→分层 mass/一次缩进；中庭→一次贯通",
      "禁止在烂布尔稿上再叠切；禁止往口里填后退墙/楼板/栏杆（Fitout 留给造型）；rebuild 后确认主量连通且中段截面不过细",
    );
  } else if (
    inspect.needsStructuralWork &&
    (/须≥\d+[（(]现\s*\d+[）)]|booleanCutCount|精细度·/.test(hint) ||
      /须≥\d+/.test(hint))
  ) {
    // Probe under-count after bake: script/measurements already meet quota.
    const detail = modelingDetailPolicy(readModelingDetailFromDir(caseDir));
    const need = detail.minBooleanCuts;
    const scriptN = countBooleanDifferenceSites(script);
    const measN = countEffectiveBooleanMeasurements(caseDir);
    const reconciled = reconcileBooleanCutCount({
      caseDir,
      probeCount: inspect.booleanCutCount ?? 0,
      script,
    });
    if (Math.max(scriptN, measN, reconciled.count) >= need) {
      rootCause = "boolean_probe_undercount";
      forceWrite = false;
      evidence.push(hint.slice(0, 220));
      evidence.push(
        `脚本布尔≈${scriptN} · measurements=${measN} · reconciled=${reconciled.count} · 门禁要求≥${need}`,
      );
      evidence.push(`sources=${reconciled.sources.join(",")}`);
      forbid.push(
        "禁止再叠 Boolean 凑数（刀数已够，是探针烤后少计）",
        "禁止整段重拆主空 / 禁止为交差改 VOID 组织",
      );
      fixPlan.push(
        "不要再加 Boolean：脚本/measurements 已达精细度配额",
        "下一动作：run_img2blender_build 或继续（系统会 reconcile booleanCutCount）后 review_img2blender_stage(stage=structural)",
        "若仍提示现1：强制 rebuild 一次刷新 blender-build.json，禁止空 write 加刀",
      );
    } else if (/未 bake|apply.*boolean|boolean.*apply|空缺未/i.test(hint)) {
      rootCause = "missing_boolean_bake";
      evidence.push(hint.slice(0, 200));
      fixPlan.push(
        "patch build_scene.py：Boolean Difference 后必须 apply（void_cut / apply_all_booleans）",
        "rebuild 后确认 probe booleanCutCount / maxMassPolygons",
      );
    } else {
      rootCause = "spin_loop";
      forceWrite = true;
      evidence.push(hint.slice(0, 200));
      evidence.push(
        `布尔配额未达标：脚本≈${scriptN} measurements=${measN} 须≥${need}`,
      );
      fixPlan.push(
        `按精细度·${detail.labelZh} 补真凹至≥${need} 刀（或改 VOID_PRIMITIVE=displace）`,
        "改完 rebuild；禁止只改字符串 / 禁止空 inspect",
      );
    }
  } else if (
    inspect.needsStructuralWork &&
    /未 bake|apply.*boolean|boolean.*apply|空缺未/i.test(hint)
  ) {
    rootCause = "missing_boolean_bake";
    evidence.push(hint.slice(0, 200));
    fixPlan.push(
      "patch build_scene.py：Boolean Difference 后必须 apply（void_cut / apply_all_booleans）",
      "rebuild 后确认 probe booleanCutCount / maxMassPolygons",
    );
  } else if (
    inspect.needsStructuralWork &&
    /环廊|wrap|≥3|未闭合|缺 Void Fitout|环绕/i.test(hint)
  ) {
    rootCause = "wrap_incomplete";
    forceWrite = true;
    evidence.push(hint.slice(0, 200));
    fixPlan.push(
      "对照参考补 ≥3 向主空轮廓（front+side+rear）；先把洞/凹组织做对并保连通",
      "结构档不要先做 Fitout；口内 deck/rail/glass 留给造型档",
      "禁止只挖 capture 可见角",
    );
  } else if (
    inspect.blockoutTodo &&
    /MASS_ASSEMBLY|装配|拼合|共心|尖瓣|rim\+\[center\]|一体轮廓|GAP_POLICY|segmented/i.test(
      hint,
    )
  ) {
    rootCause = "mass_assembly";
    evidence.push(hint.slice(0, 200));
    fixPlan.push(
      "先声明 MASS_ASSEMBLY（有缝分块用 segmented + GAP_POLICY='readable'）",
      "每块独立外包络拼合；删除 rim+[center] / 共心尖瓣切片",
      "SCULPT_PASS='blockout'；对照俯视保留块间缝，禁止一笔画完再切开",
    );
  } else if (
    inspect.blockoutTodo &&
    /高细|比例|剪影|进深|多视角|IoU|脚手架|空场景/i.test(hint)
  ) {
    rootCause = "proportion";
    evidence.push(hint.slice(0, 200));
    if (fs.existsSync(path.join(caseDir, "renders", "cmp-blockout.png"))) {
      evidence.push("renders/cmp-blockout.png 存在");
    }
    fixPlan.push(
      "对照 cmp-blockout.png + 证据图 rewrite mass-podium-* / mass-tower-* 比例",
      "SCULPT_PASS='blockout'；EMPTY_SCENE=False；禁止默认 32×16×56",
      "细高参考须 3D 高细比达标，禁相机填画幅假过关",
    );
  } else if (
    /SCULPT_PASS|错档|跳档|禁止跳/i.test(hint) ||
    (inspect.sculptPass === "material-pass" &&
      (inspect.formTodo || inspect.needsStructuralWork || inspect.blockoutTodo))
  ) {
    rootCause = "wrong_pass";
    evidence.push(`sculptPass=${inspect.sculptPass} next=${inspect.nextPass}`);
    evidence.push(hint.slice(0, 160));
    fixPlan.push(
      `把 SCULPT_PASS 改回 '${inspect.nextPass || "blockout"}' 并完成该档几何`,
      "禁止只改字符串跳档",
    );
  } else if (
    isEquipmentCase(caseDir) &&
    inspect.formTodo &&
    !inspect.needsStructuralWork &&
    !inspect.blockoutTodo
  ) {
    // Equipment detail-parts: never route to building Fitout / accent substages.
    rootCause = "equipment_detail";
    forceWrite = true;
    const parts = readEquipmentPartsFromDir(caseDir);
    const gate = assessEquipmentScriptGate({
      script,
      familyId: readEquipmentFamilyFromDir(caseDir),
      stage: "form-refinement",
      caseParts: parts,
    });
    evidence.push("设备模式 formTodo：细部零件档");
    evidence.push(hint.slice(0, 200));
    if (!parts) evidence.push("缺 reviews/equipment-parts.json");
    if (!gate.ok) {
      evidence.push(...gate.reasons.slice(0, 3));
    } else {
      evidence.push("设备细部门禁已绿 → 应 review form，勿空转 Fitout");
      forceWrite = false;
    }
    forbid.push(
      "禁止套用建筑 FORM_SUBSTAGE / Fitout / 环楼 / 点缀",
      "禁止打回 structural 重捏主体",
      "禁止周边杆件/内部剖视凑数",
    );
    if (!parts) {
      fixPlan.push(
        "立刻 derive_img2equipment_parts → reviews/equipment-parts.json",
        "再按清单补 detail-*；写后 CLI 成功再 review_img2blender_stage(stage=form)",
      );
    } else if (!gate.ok) {
      fixPlan.push(
        `按清单补缺零件：${gate.reasons.slice(0, 2).join("；")}`,
        "SCULPT_PASS='form-refinement'；命名 detail-*；禁止建筑 facade/floor",
        "写后 CLI 成功再 review_img2blender_stage(stage=form)",
      );
    } else {
      fixPlan.push(
        "细部硬门禁已过：立刻 review_img2blender_stage(stage=form)",
        "验收通过后再 material-pass；禁止再堆无关 detail 空转",
      );
    }
  } else if (
    inspect.formTodo &&
    !inspect.needsStructuralWork &&
    !inspect.blockoutTodo &&
    !isEquipmentCase(caseDir) &&
    !loadFitoutBrief(caseDir)
  ) {
    // Missing brief deadlocks Fitout substage (canFormBestEffortRelease was hard-false).
    rootCause = "missing_fitout_brief";
    const resolved = resolveFitoutBrief(caseDir, script);
    const hasCraft =
      scriptHasFitoutInteriorCraft(script) ||
      scriptHasGlazedApertureSkin(script);
    evidence.push("formTodo=true 且缺 reviews/fitout-brief.json");
    evidence.push(hint.slice(0, 200));
    if (resolved?.source === "script") {
      evidence.push("脚本已有 FITOUT_* / craft，可落盘脚本回退 brief");
    }
    if (hasCraft) evidence.push("脚本已有 Fitout 几何，禁止再空转加盒子");
    forbid.push(
      "结构已放行 → 禁止打回 structural",
      "禁止无 brief 继续堆 Fitout 盒子交差",
    );
    if (resolved) {
      forceWrite = false;
      try {
        ensureFitoutBriefOnDisk(caseDir, script);
        evidence.push("已机械写入 fitout-brief.json（source=script）");
      } catch (err) {
        evidence.push(
          `落盘 brief 失败：${err instanceof Error ? err.message : String(err)}`,
        );
      }
      fixPlan.push(
        "fitout-brief 已/应落盘：下一动作按 FORM_SUBSTAGE 推进（fitout 齐则 ring），禁止再空 write 堆盒子",
        "若仍 formTodo：检查内缩声明 FITOUT_GLASS_SKIN_INSET 与口内 deck；然后 review_img2blender_stage(stage=form)",
      );
    } else {
      forceWrite = false;
      fixPlan.push(
        "立刻 derive_img2blender_fitout_brief（对照参考写 fitoutClass/apertureSeal/glassPlacement）",
        "有 brief 后再写 FORM_SUBSTAGE='fitout' 口内/内缩壳；禁止无 brief 空转",
      );
    }
  } else if (
    !isEquipmentCase(caseDir) &&
    inspect.formTodo &&
    !inspect.needsStructuralWork &&
    !inspect.blockoutTodo &&
    (scriptLooksFlushGlazedSkin(script) ||
      scriptLooksDisorderlyInteriorFitout(script) ||
      /glass-skin|flush|内缩|Fitout|口内|零乱|glazedSkinInset|interiorOrderly|form-refinement|fitout-mismatch|open_terrace|fitoutClass|先 Fitout/i.test(
        [
          hint,
          ...(inspect.stageReviewIssues || []),
          ...(inspect.stageReviewFix || []),
        ].join(" "),
      ) ||
      inspect.stageReviewPending === "form")
  ) {
    // Structure already released (incl. best-effort) — form-only quality repair.
    rootCause = "form_fitout_quality";
    forceWrite = true;
    const formIssueBlob = [
      hint,
      ...(inspect.stageReviewIssues || []),
      ...(inspect.stageReviewFix || []),
    ].join(" ");
    const briefMismatch =
      /fitout-mismatch|fitoutClass|open_terrace|缺少口内|口内填充|ReferenceFitoutBrief/i.test(
        formIssueBlob,
      );
    evidence.push("formTodo=true；结构已放行，只改造型 Fitout/封皮质量");
    evidence.push(hint.slice(0, 220));
    if (briefMismatch) {
      evidence.push("Fitout 契约/brief 冲突：优先纠口内或改 FITOUT_CLASS，禁止先补环楼");
    }
    if (scriptLooksFlushGlazedSkin(script)) {
      evidence.push("脚本 glass-skin 未见内缩声明（疑似 flush 外包络）");
    }
    if (scriptLooksDisorderlyInteriorFitout(script)) {
      evidence.push("脚本口内 Fitout 疑似零乱（歪斜 deck / 杆件堆叠）");
    }
    evidence.push(...(inspect.stageReviewIssues || []).slice(0, 2));
    forbid.push(
      "结构已放行（含 best-effort）→ 禁止打回 structural / 禁止重捏主空 / 禁止改 VOID_*",
      "Fitout 未齐时禁止先补环楼横带/窗框/mullion 空转",
    );
    fixPlan.push(
      briefMismatch
        ? FORM_FITOUT_LOCK_FIX
        : "只改 form-refinement：按 FORM_SUBSTAGE 分批（先 fitout 再 ring），不动 mass/主空",
      "若 apertureSeal=glazed_skin：glass-skin 内缩，声明 FITOUT_GLASS_SKIN_INSET=…（禁止 flush）",
      "口内 deck/slab 近水平整齐；删倾斜碎板与 dense 窗框堆叠",
      "CLI 超时：砍 ring 循环，保留 Fitout；写后等 CLI 成功再继续子阶段 / review form",
    );
  } else if (
    !script.trim() ||
    /暂无|立刻 write|空转|禁止结束/i.test(params.recentFingerprint || "")
  ) {
    rootCause = "no_write";
    evidence.push(script.trim() ? "有脚本但连跑无有效 write" : "缺 build_scene.py");
    evidence.push(`statusLabel=${inspect.statusLabel}`);
    fixPlan.push(
      `立刻 write_img2blender_scene → scripts/build_scene.py（当前档 ${inspect.nextPass || inspect.previewPass}）`,
      "禁止只 inspect / 复述状态",
    );
  } else if (
    /软提示|误拦|false|探针|门禁与参考不符/i.test(hint) &&
    /有凹才凹|实墙|不要硬挖/.test(hint)
  ) {
    rootCause = "false_gate";
    forceWrite = true;
    evidence.push(hint.slice(0, 200));
    fixPlan.push(
      "核对门禁文案与参考：平墙勿硬挖；真凹才 Boolean",
      "若门禁误判：按证据改脚本命名/开口 token 让探针识别，禁止写假过关 JSON",
    );
  } else if (
    cli.timedOut ||
    cli.ok === false ||
    /CLI 失败|超时/i.test(inspect.statusLabel || "")
  ) {
    rootCause = "cli_timeout";
    evidence.push(`blender-cli: ${cli.error.slice(0, 160) || inspect.statusLabel}`);
    evidence.push(`statusLabel=${inspect.statusLabel}`);
    if (heavyRender) evidence.push("脚本含 Cycles/render");
    if (inspect.formTodo && !inspect.needsStructuralWork) {
      forbid.push("结构已放行 → CLI 超时只删减造型细部，禁止打回 structural");
      fixPlan.push(
        "form 档 CLI 超时：删 dense 窗框/Cycles/render，保留内缩 glass-skin + 整齐 deck",
        "声明 FITOUT_GLASS_SKIN_INSET；写后等 CLI 成功再 review form；禁止重捏主空",
      );
    } else {
      fixPlan.push(
        "删减 build_scene.py：去掉 Cycles/render/过重循环细部，保留当前档必要几何",
        "写后等 CLI 成功再推进；禁止连续空 write",
      );
    }
    } else {
      rootCause = "spin_loop";
      forceWrite = true;
      evidence.push(`hint=${hint.slice(0, 200)}`);
      evidence.push(
        `todos blockout=${inspect.blockoutTodo} structural=${inspect.needsStructuralWork} form=${inspect.formTodo} material=${inspect.materialTodo}`,
      );
      if (
        isEquipmentCase(caseDir) &&
        inspect.formTodo &&
        !inspect.needsStructuralWork
      ) {
        rootCause = "equipment_detail";
        forbid.push(
          "禁止套用建筑 FORM_SUBSTAGE / Fitout / 环楼 / 点缀",
          "禁止打回 structural",
        );
        evidence.push("兜底命中设备 form：改判 equipment_detail");
        fixPlan.push(
          "按 reviews/equipment-parts.json 补/核 detail-*",
          "硬门禁绿后立刻 review_img2blender_stage(stage=form)；禁止空转 inspect",
        );
      } else if (
        !isEquipmentCase(caseDir) &&
        inspect.formTodo &&
        !inspect.needsStructuralWork &&
        inspect.stageReviewPending === "form"
      ) {
        rootCause = "form_fitout_quality";
        forbid.push(
          "结构已放行 → 禁止打回 structural / 禁止重捏主空 / 禁止改 VOID_*",
          "Fitout 未齐时禁止先补环楼横带/窗框空转",
        );
        evidence.push("form 验收空转：按 Fitout 质量修，不回结构");
        fixPlan.push(
          FORM_FITOUT_LOCK_FIX,
          "禁止再空转 review；write form-refinement：先口内 deck/纠 brief，再 ring",
          ...(inspect.stageReviewFix || []).slice(0, 2),
          "改完 CLI 成功后再 review_img2blender_stage(stage=form)",
        );
      } else if (inspect.needsStageReview && inspect.stageReviewFailed) {
      rootCause = "spin_loop";
      evidence.push(`验收未过 ${inspect.stageReviewPending} 却反复 review`);
      evidence.push(...(inspect.stageReviewIssues || []).slice(0, 2));
      const structuralRebuild =
        inspect.stageReviewPending === "structural" &&
        (inspect.voidIntegrityFail ||
          /(细核|碎段|叠切|连通)/i.test(
            [...(inspect.stageReviewIssues || []), ...(inspect.stageReviewFix || [])].join(
              " ",
            ),
          ));
      fixPlan.push(
        `禁止再 review；先 write scripts/build_scene.py 按 fix 改 ${inspect.stageReviewPending}`,
        ...(inspect.stageReviewFix || []).slice(0, 2),
        structuralRebuild
          ? "结构碎稿：允许整段按主空原语重捏（连续带用位移，局部洞用布尔），禁止再叠布尔"
          : `改完 CLI 成功后再 review_img2blender_stage(stage=${inspect.stageReviewPending})`,
        structuralRebuild
          ? `改完 CLI 成功后再 review_img2blender_stage(stage=${inspect.stageReviewPending})`
          : "",
      );
      forceWrite = true;
    } else if (inspect.needsStageReview) {
      rootCause = "unknown";
      evidence.push(`needsStageReview=${inspect.stageReviewPending}`);
      fixPlan.push(
        `先 review_img2blender_stage(stage=${inspect.stageReviewPending})`,
        "验收 fail 再按 issues/fix 小改当前档（禁止只重复验收）",
      );
      forceWrite = false;
    } else {
      fixPlan.push(
        `按 hint 最小改动 write scripts/build_scene.py（档=${inspect.nextPass}）`,
        "改完 rebuild；禁止空转 inspect；同一失败勿重复整段粘贴",
      );
    }
  }

  if (/boolean|Boolean|DIFFERENCE/.test(script) && !/apply|void_cut/.test(script)) {
    if (rootCause === "unknown" || rootCause === "missing_boolean_bake" || rootCause === "spin_loop") {
      rootCause = "missing_boolean_bake";
      evidence.push("脚本含 Boolean 但未见 apply/void_cut");
      if (!fixPlan.some((s) => /apply/i.test(s))) {
        fixPlan.unshift("Boolean 后必须 apply（void_cut / apply_all_booleans）");
      }
    }
  }

  // Mechanical intervene:
  // 0) script_syntax → restore last-good (never strip Cycles as a fake fix)
  // 1) cli_timeout / heavy render → strip Cycles first (does not need hang rewrite)
  // 2) kwargs/stack OR missing hang while assets ready → material hang repair
  let autoPatched = false;
  let autoPatchDetail = "";
  if (rootCause === "script_syntax") {
    const synRepair = tryMechanicalScriptSyntaxRepair(caseDir);
    if (synRepair.patched) {
      autoPatched = true;
      autoPatchDetail = synRepair.detail;
      evidence.unshift(`机械介入：${synRepair.detail}`);
      fixPlan.unshift(
        "系统已回滚到上次语法正确的 build_scene.py：立刻等 CLI 成功（或 run_img2blender_build），再按当前档最小 patch",
        "禁止再整文件重写；禁止再次引入坏缩进/半截 material-pass",
      );
      forceWrite = false;
      // After rollback, also strip Cycles if the restored copy still has them.
      const stripAfter = tryMechanicalStripHeavyRender(caseDir);
      if (stripAfter.patched) {
        autoPatchDetail = `${autoPatchDetail}；${stripAfter.detail}`;
        evidence.unshift(`机械介入：${stripAfter.detail}`);
      }
    } else {
      evidence.push(`机械回滚未执行：${synRepair.detail}`);
      forceWrite = true;
    }
  } else if (
    rootCause === "cli_timeout" ||
    ((cli.ok === false || cli.timedOut) &&
      (heavyRender || hangBlocks >= 4 || inspect.materialTodo))
  ) {
    const cliRepair = tryMechanicalCliTimeoutRepair(caseDir, {
      materialHungCount: hung,
    });
    if (cliRepair.patched) {
      autoPatched = true;
      autoPatchDetail = cliRepair.detail;
      evidence.unshift(`机械介入：${cliRepair.detail}`);
      fixPlan.unshift(
        "系统已机械剥离重渲染/整理挂图：立刻等 CLI 成功（或 run_img2blender_build），再按当前档 review",
        "禁止再往 build_scene.py 末尾加 CYCLES / ops.render；禁止叠写重复 material-pass",
      );
      forceWrite = false;
    }
  }
  // Re-read script if stripped; hang repair may still apply when strip alone was not enough.
  const scriptAfterCli = autoPatched ? readScriptFull(caseDir) : script;
  const brokenHang = detectBrokenMaterialHang({
    scriptContent: scriptAfterCli,
    assetPngCount: assets,
  });
  const needHang = scriptNeedsMechanicalMaterialHang({
    scriptContent: scriptAfterCli,
    assetPngCount: assets,
    materialHungCount: hung,
  });
  if (
    // Syntax round only restores last-good (+ optional Cycles strip). Never
    // rewrite hang in the same diagnose — that would clobber the rollback.
    rootCause !== "script_syntax" &&
    assets >= 2 &&
    needHang.needed &&
    (cli.ok === false ||
      rootCause === "cli_timeout" ||
      rootCause === "material_hung" ||
      brokenHang.bad ||
      hung < 1)
  ) {
    const repair = tryMechanicalMaterialHangRepair(caseDir, {
      materialHungCount: hung,
    });
    if (repair.patched) {
      autoPatched = true;
      autoPatchDetail = autoPatchDetail
        ? `${autoPatchDetail}；${repair.detail}`
        : repair.detail;
      evidence.unshift(`机械介入：${repair.detail}`);
      if (brokenHang.bad || needHang.reason) {
        evidence.push(brokenHang.reason || needHang.reason);
      }
      fixPlan.unshift(
        "系统已自动写入/修好挂图：立刻等 CLI 成功（或 run_img2blender_build），再 review_img2blender_stage(stage=material)",
        "禁止再空转 paint / 叠写 material-pass；禁止 inspect.signature/**kwargs；禁止末尾 Cycles/render",
      );
      forceWrite = false;
      if (rootCause === "unknown" || rootCause === "spin_loop") {
        rootCause = "material_hung";
      }
    }
  }

  const fingerprint = computeUnstickFingerprint({
    hint,
    nextPass: inspect.nextPass,
    scriptMtimeMs: autoPatched ? scriptMtimeMs(caseDir) : mtime,
    booleanCutCount: undefined,
    materialHungCount: hung,
    assetPngCount: assets,
    cliOk: cli.ok,
    cliError: cli.error,
  });

  const doc: UnstickDiagnosisV1 = {
    schema: UNSTICK_SCHEMA,
    case: caseName,
    rootCause,
    evidence: evidence.slice(0, 10),
    fixPlan: fixPlan.slice(0, 8),
    fingerprint,
    diagnosedAt: new Date().toISOString(),
    forceWrite,
    forbid,
    ...(autoPatched
      ? { autoPatched: true, autoPatchDetail }
      : {}),
  };
  saveUnstickDiagnosis(caseDir, doc);
  return doc;
}

export function summarizeUnstick(doc: UnstickDiagnosisV1): string {
  return [
    `排障 ${doc.rootCause}`,
    `证据：${doc.evidence.slice(0, 2).join("；")}`,
    `计划：${doc.fixPlan.slice(0, 3).join(" → ")}`,
    doc.forceWrite ? "下一动作：必须 write build_scene.py" : "下一动作：先按 plan（可能先 review）",
  ].join(" | ");
}

export function buildUnstickNudge(
  doc: UnstickDiagnosisV1,
  opts?: { repairRound?: boolean },
): string {
  const repair = opts?.repairRound === true;
  return [
    repair
      ? `[维修轮 unstick] case=${doc.case} rootCause=${doc.rootCause}`
      : `[死循环排障 unstick] case=${doc.case} rootCause=${doc.rootCause}`,
    repair
      ? "催办/强制推进已耗尽，系统强制转入维修轮（不停止会话）。已写入 reviews/unstick-diagnosis.json。"
      : "已写入 reviews/unstick-diagnosis.json。禁止结束、禁止再空转 inspect。",
    doc.autoPatched
      ? `【机械已介入】${doc.autoPatchDetail || "已自动修补"}。下一动作：确认 CLI 成功 → 按当前档 review。禁止再叠写挂图/重渲染。`
      : "",
    `证据：\n- ${doc.evidence.join("\n- ")}`,
    `fixPlan：\n- ${doc.fixPlan.join("\n- ")}`,
    `禁止：\n- ${doc.forbid.join("\n- ")}`,
    doc.autoPatched
      ? "立刻唯一动作：run_img2blender_build（若工具可用）或短 write 触发 CLI，再 review。"
      : doc.forceWrite
        ? "立刻唯一动作：write_img2blender_scene → scripts/build_scene.py（按 fixPlan 最短 patch）。"
        : "立刻按 fixPlan 执行（含 review_img2blender_stage 若点名）。",
  ]
    .filter(Boolean)
    .join("\n");
}

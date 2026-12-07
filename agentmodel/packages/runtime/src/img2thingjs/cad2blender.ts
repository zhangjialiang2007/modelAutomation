/**
 * CAD2Blender: DWG/DXF → Analyze brief → Model from brief → Verify vs brief → GLB.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { runBlenderCaseBuild } from "./blender";
import { writeProjectKindToDir } from "./campus";
import {
  CAD_ANALYSIS_REL,
  readCadAnalysis,
} from "./cadAnalysis";
import {
  CAD_CLUSTERS_REL,
  CAD_SEMANTICS_REL,
  readCadClusters,
  readCadSemantics,
} from "./cadSemantics";

export const CAD_MANIFEST_REL = path.join("reviews", "cad-manifest.json");
export const CAD_GATE_REL = path.join("reviews", "cad-gate.json");
export const CAD_BRIEF_REL = path.join("reviews", "cad-drawing-brief.json");
export const CAD_VERIFY_REL = path.join("reviews", "cad-verify.json");
export { CAD_CLUSTERS_REL, CAD_SEMANTICS_REL, CAD_ANALYSIS_REL };

export type CadManifest = {
  schema?: string;
  wallCount?: number;
  bbox?: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    width: number;
    depth: number;
  };
  unitNote?: string;
  pass?: string;
  walls?: unknown[];
  selectedClusterId?: string;
};

export type CadPipelineResult = {
  ok: boolean;
  needsSemantics?: boolean;
  wallCount: number;
  clusterCount?: number;
  defaultClusterId?: string | null;
  bbox: CadManifest["bbox"] | null;
  scriptPath: string | null;
  dxfPath: string | null;
  previewPath: string | null;
  glbPath: string | null;
  glbOk: boolean;
  error?: string;
  stdout?: string;
  stderr?: string;
};

function pythonExe(): string {
  return (
    String(process.env.PYTHON_PATH || process.env.PYTHON || "").trim() ||
    "python"
  );
}

function cadScriptsDir(img2Root: string): string {
  return path.join(img2Root, "scripts", "cad2blender");
}

function runPython(params: {
  script: string;
  args: string[];
  cwd?: string;
  timeoutMs?: number;
}): Promise<{ code: number; stdout: string; stderr: string }> {
  const exe = pythonExe();
  return new Promise((resolve) => {
    const child = spawn(exe, [params.script, ...params.args], {
      cwd: params.cwd,
      windowsHide: true,
      env: process.env,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      resolve({
        code: -1,
        stdout,
        stderr: stderr + "\n[timeout]",
      });
    }, params.timeoutMs ?? 120_000);
    child.stdout.on("data", (d) => {
      stdout += String(d);
    });
    child.stderr.on("data", (d) => {
      stderr += String(d);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({
        code: 1,
        stdout,
        stderr: `${stderr}\n${err.message}`,
      });
    });
  });
}

export function isCadCase(caseDirPath: string): boolean {
  try {
    const kindPath = path.join(caseDirPath, "reviews", "project-kind.json");
    if (fs.existsSync(kindPath)) {
      const raw = JSON.parse(fs.readFileSync(kindPath, "utf8")) as {
        kind?: string;
      };
      if (String(raw.kind || "").toLowerCase() === "cad") return true;
    }
  } catch {
    /* ignore */
  }
  return fs.existsSync(path.join(caseDirPath, CAD_MANIFEST_REL));
}

export function readCadManifest(caseDirPath: string): CadManifest | null {
  const full = path.join(caseDirPath, CAD_MANIFEST_REL);
  if (!fs.existsSync(full)) return null;
  try {
    return JSON.parse(fs.readFileSync(full, "utf8")) as CadManifest;
  } catch {
    return null;
  }
}

export type CadDrawingBrief = {
  schema?: string;
  status?: string;
  phase?: string;
  building?: { floorCount?: number; storeyHeightM?: number };
  envelope?: { w?: number; d?: number; h?: number };
  floors?: unknown[];
  checks?: { titlesOk?: boolean; geometryOk?: boolean; semanticsMerged?: boolean };
};

export type CadVerifyDoc = {
  schema?: string;
  ok?: boolean;
  reasons?: string[];
  fixHints?: string[];
  checks?: unknown[];
};

export function readCadBrief(caseDirPath: string): CadDrawingBrief | null {
  const full = path.join(caseDirPath, CAD_BRIEF_REL);
  if (!fs.existsSync(full)) return null;
  try {
    return JSON.parse(fs.readFileSync(full, "utf8")) as CadDrawingBrief;
  } catch {
    return null;
  }
}

export function readCadVerify(caseDirPath: string): CadVerifyDoc | null {
  const full = path.join(caseDirPath, CAD_VERIFY_REL);
  if (!fs.existsSync(full)) return null;
  try {
    return JSON.parse(fs.readFileSync(full, "utf8")) as CadVerifyDoc;
  } catch {
    return null;
  }
}

export function inspectCadCase(caseDirPath: string): {
  ok: boolean;
  wallCount: number;
  hasManifest: boolean;
  hasClusters: boolean;
  hasSemantics: boolean;
  hasAnalysis: boolean;
  analysisSummary: string | null;
  hasBrief: boolean;
  briefStatus: string | null;
  hasScript: boolean;
  hasGlb: boolean;
  glbBytes: number;
  verifyOk: boolean | null;
  needsSemantics: boolean;
  selectedClusterId: string | null;
  massMode: string | null;
  workflow: string[];
  reasons: string[];
  fixHints: string[];
} {
  const man = readCadManifest(caseDirPath);
  const clusters = readCadClusters(caseDirPath);
  const sem = readCadSemantics(caseDirPath);
  const analysis = readCadAnalysis(caseDirPath);
  const brief = readCadBrief(caseDirPath);
  const verify = readCadVerify(caseDirPath);
  const wallCount = Math.max(0, Math.round(Number(man?.wallCount) || 0));
  const script = path.join(caseDirPath, "scripts", "build_scene.py");
  const glb = path.join(caseDirPath, "exports", "model.glb");
  const hasGlb = fs.existsSync(glb);
  const glbBytes = hasGlb ? fs.statSync(glb).size : 0;
  const hasScript = fs.existsSync(script);
  const scriptTxt = hasScript ? fs.readFileSync(script, "utf8") : "";
  const isExterior =
    /mass-floor-|mass-unit|mass-podium|mass-tower|villa-stacked|FROM_BRIEF|drawing-brief|P1\.5|P1 exterior/i.test(
      scriptTxt,
    );
  const isWallForest =
    /cad-wall-\d+/i.test(scriptTxt) &&
    !/mass-floor-|mass-unit|mass-podium/i.test(scriptTxt);

  const reasons: string[] = [];
  const fixHints: string[] = [];
  if (!man) {
    reasons.push("缺少 reviews/cad-manifest.json");
    fixHints.push("run_cad2blender_pipeline 解析 DXF/DWG");
  } else if (wallCount < 1) {
    reasons.push("墙段为 0");
    fixHints.push("检查图层；或安装 ezdxf 后重解析");
  }
  if (!clusters?.clusters?.length) {
    reasons.push("缺少 reviews/cad-clusters.json");
    fixHints.push("run_cad2blender_pipeline 完成聚类");
  }
  if (!brief) {
    reasons.push("缺少 reviews/cad-drawing-brief.json（Analyze）");
    fixHints.push("run_cad2blender_pipeline 生成图纸简报");
  } else if (brief.status !== "ready") {
    reasons.push(`图纸简报未就绪 status=${brief.status}`);
    fixHints.push("derive_cad_semantics 合并语义后再 Continue");
  }
  const analysisSource = String(
    (analysis as { source?: string } | null)?.source || "",
  );
  const analysisIsLlm = analysisSource === "llm";
  if (!analysis) {
    reasons.push("缺少 reviews/cad-analysis.json（LLM 读图结论+建模方案）");
    fixHints.push("derive_cad_semantics 深读图纸，先出结论再建模");
  } else if (!analysisIsLlm) {
    reasons.push(
      `cad-analysis.source=${analysisSource || "?"}（非 LLM，须重新深读）`,
    );
    fixHints.push("derive_cad_semantics force=true（禁止用 bootstrap 占位交差）");
  } else if (
    !Array.isArray(analysis.conclusions) ||
    analysis.conclusions.length < 2 ||
    !analysis.modelingPlan?.steps?.length
  ) {
    reasons.push("cad-analysis 过薄（结论/步骤不足）");
    fixHints.push("derive_cad_semantics force=true 重做读图分析");
  }
  const needsSemantics = !sem || !analysis || !analysisIsLlm;
  if (!sem) {
    reasons.push("缺少 reviews/cad-semantics.json（Analyze 未完成）");
    fixHints.push("derive_cad_semantics → 再 continue_cad2blender_case");
  }
  if (sem && analysis && brief?.status === "ready" && !hasScript) {
    reasons.push("缺少 scripts/build_scene.py（Model）");
    fixHints.push("continue_cad2blender_case 按 modelingPlan 建模");
  }
  if (sem && isWallForest) {
    reasons.push("仍是全图挤墙脚本，不是 brief 驱动外立面");
    fixHints.push("有 brief 后重跑 continue_cad2blender_case");
  }
  if (sem && hasScript && (!hasGlb || glbBytes < 200)) {
    reasons.push("缺少有效 exports/model.glb");
    fixHints.push("跑 Blender CLI 导出 GLB");
  }
  if (hasGlb && glbBytes >= 200 && verify && verify.ok === false) {
    reasons.push(...(verify.reasons || ["对尺核对未通过"]));
    fixHints.push(...(verify.fixHints || ["核对 cad-drawing-brief vs cad-gate"]));
  }
  if (hasGlb && glbBytes >= 200 && !verify) {
    reasons.push("缺少 reviews/cad-verify.json（Verify）");
    fixHints.push("continue 后应自动 verify；或重跑 continue_cad2blender_case");
  }

  const verifyOk =
    verify == null ? null : Boolean(verify.ok) && !(verify.reasons || []).length;

  // Success = real LLM analysis + brief ready + Model + GLB + Verify ok
  const ok =
    Boolean(man) &&
    wallCount >= 1 &&
    Boolean(clusters?.clusters?.length) &&
    Boolean(sem) &&
    Boolean(analysis) &&
    analysisIsLlm &&
    Boolean(analysis.conclusions?.length) &&
    Boolean(analysis.modelingPlan?.steps?.length) &&
    Boolean(brief) &&
    brief.status === "ready" &&
    hasScript &&
    isExterior &&
    !isWallForest &&
    hasGlb &&
    glbBytes >= 200 &&
    verifyOk === true;

  return {
    ok,
    wallCount,
    hasManifest: Boolean(man),
    hasClusters: Boolean(clusters?.clusters?.length),
    hasSemantics: Boolean(sem),
    hasAnalysis: Boolean(analysis),
    analysisSummary: analysis?.summary || null,
    hasBrief: Boolean(brief),
    briefStatus: brief?.status || null,
    hasScript,
    hasGlb: hasGlb && glbBytes >= 200,
    glbBytes,
    verifyOk,
    needsSemantics,
    selectedClusterId: sem?.selectedClusterId || null,
    massMode: isExterior
      ? "from-analysis-plan"
      : isWallForest
        ? "wall-forest"
        : null,
    workflow: ["analyze", "model", "verify"],
    reasons: ok ? [] : reasons,
    fixHints: ok ? [] : fixHints,
  };
}

async function runExteriorGenerate(params: {
  img2Root: string;
  caseDir: string;
}): Promise<{ code: number; stdout: string; stderr: string }> {
  const script = path.join(
    cadScriptsDir(params.img2Root),
    "generate_exterior_scene.py",
  );
  return runPython({
    script,
    args: ["--case-dir", params.caseDir],
    cwd: path.dirname(script),
    timeoutMs: 60_000,
  });
}

export async function runCadAnalyzeBrief(params: {
  img2Root: string;
  caseDir: string;
  requireSemantics?: boolean;
}): Promise<{ code: number; stdout: string; stderr: string }> {
  const script = path.join(cadScriptsDir(params.img2Root), "drawing_brief.py");
  const args = ["--case-dir", params.caseDir];
  if (params.requireSemantics) args.push("--require-semantics");
  return runPython({
    script,
    args,
    cwd: path.dirname(script),
    timeoutMs: 60_000,
  });
}

export async function runCadVerify(params: {
  img2Root: string;
  caseDir: string;
}): Promise<{ code: number; stdout: string; stderr: string }> {
  const script = path.join(
    cadScriptsDir(params.img2Root),
    "verify_against_brief.py",
  );
  return runPython({
    script,
    args: ["--case-dir", params.caseDir],
    cwd: path.dirname(script),
    timeoutMs: 30_000,
  });
}

/** Parse + cluster only (or exterior if semantics already present). */
export async function runCadPipeline(params: {
  img2Root: string;
  caseDir: string;
  cadAbsPath: string;
  runBlender?: boolean;
  forceExteriorBootstrap?: boolean;
}): Promise<CadPipelineResult> {
  const caseDir = path.resolve(params.caseDir);
  const cadAbs = path.resolve(params.cadAbsPath);
  if (!fs.existsSync(cadAbs)) {
    return {
      ok: false,
      wallCount: 0,
      bbox: null,
      scriptPath: null,
      dxfPath: null,
      previewPath: null,
      glbPath: null,
      glbOk: false,
      error: `CAD 文件不存在: ${cadAbs}`,
    };
  }
  fs.mkdirSync(path.join(caseDir, "reviews"), { recursive: true });
  fs.mkdirSync(path.join(caseDir, "cad"), { recursive: true });
  writeProjectKindToDir(caseDir, "cad");
  try {
    const ext = path.extname(cadAbs).toLowerCase();
    const durable =
      ext === ".dwg"
        ? path.join(caseDir, "cad", "source.dwg")
        : path.join(caseDir, "cad", "source.dxf");
    if (path.resolve(cadAbs) !== path.resolve(durable)) {
      fs.copyFileSync(cadAbs, durable);
    }
  } catch {
    /* non-fatal */
  }

  const script = path.join(cadScriptsDir(params.img2Root), "run_pipeline.py");
  if (!fs.existsSync(script)) {
    return {
      ok: false,
      wallCount: 0,
      bbox: null,
      scriptPath: null,
      dxfPath: null,
      previewPath: null,
      glbPath: null,
      glbOk: false,
      error: `缺少管线脚本: ${script}`,
    };
  }

  const args = ["--case-dir", caseDir, "--cad", cadAbs];
  if (params.forceExteriorBootstrap) args.push("--force-exterior");

  const py = await runPython({
    script,
    args,
    cwd: path.dirname(script),
    timeoutMs: 180_000,
  });
  if (py.code !== 0) {
    return {
      ok: false,
      wallCount: 0,
      bbox: null,
      scriptPath: null,
      dxfPath: null,
      previewPath: null,
      glbPath: null,
      glbOk: false,
      error: py.stderr.slice(0, 1500) || py.stdout.slice(0, 1500),
      stdout: py.stdout,
      stderr: py.stderr,
    };
  }

  const man = readCadManifest(caseDir);
  const clusters = readCadClusters(caseDir);
  const analysis = readCadAnalysis(caseDir);
  const llmAnalysisReady =
    Boolean(analysis) &&
    String(analysis?.source || "") === "llm" &&
    Boolean(readCadSemantics(caseDir));
  const scriptPath = path.join(caseDir, "scripts", "build_scene.py");
  const dxfPath = path.join(caseDir, "cad", "source.dxf");
  const previewPath = path.join(caseDir, "renders", "cad-preview.png");

  // Hard stop: run_pipeline is Analyze-only. Modeling only via continueCadExterior
  // after LLM analysis — never auto-extrude just because old semantics exist.
  if (!params.forceExteriorBootstrap) {
    writeCadPipelineStatus(caseDir, {
      wallCount: Number(man?.wallCount) || 0,
      glbOk: false,
      phase: "analyze",
      clusterCount: clusters?.clusterCount || 0,
    });
    return {
      ok: false,
      needsSemantics: !llmAnalysisReady,
      wallCount: Number(man?.wallCount) || 0,
      clusterCount: clusters?.clusterCount || 0,
      defaultClusterId: clusters?.defaultClusterId || null,
      bbox: man?.bbox || null,
      scriptPath: null,
      dxfPath: fs.existsSync(dxfPath) ? dxfPath : null,
      previewPath: fs.existsSync(previewPath) ? previewPath : null,
      glbPath: null,
      glbOk: false,
      stdout: py.stdout,
      stderr: py.stderr,
      error: llmAnalysisReady
        ? "Analyze 解析完成。已有 LLM 分析：请先向用户汇报 conclusions/modelingPlan，再 continue_cad2blender_case 建模（本工具不建 GLB）。"
        : "Analyze 解析完成（manifest/clusters/brief）。下一步必须 derive_cad_semantics（LLM 读图→结论+方案并汇报用户），禁止直接出模型。",
    };
  }

  return finishWithBlender({
    img2Root: params.img2Root,
    caseDir,
    man,
    clusters,
    scriptPath,
    dxfPath,
    previewPath,
    runBlender: params.runBlender !== false,
    stdout: py.stdout,
    stderr: py.stderr,
  });
}

/** After semantics written: generate exterior + optional Blender. */
export async function continueCadExterior(params: {
  img2Root: string;
  caseDir: string;
  runBlender?: boolean;
}): Promise<CadPipelineResult> {
  const caseDir = path.resolve(params.caseDir);
  const man = readCadManifest(caseDir);
  const clusters = readCadClusters(caseDir);
  {
    const analysis = readCadAnalysis(caseDir);
    const llmOk =
      Boolean(analysis) &&
      String(analysis?.source || "") === "llm" &&
      Boolean(readCadSemantics(caseDir));
    if (!llmOk) {
      return {
        ok: false,
        needsSemantics: true,
        wallCount: Number(man?.wallCount) || 0,
        clusterCount: clusters?.clusterCount || 0,
        defaultClusterId: clusters?.defaultClusterId || null,
        bbox: man?.bbox || null,
        scriptPath: null,
        dxfPath: null,
        previewPath: null,
        glbPath: null,
        glbOk: false,
        error:
          "缺少 LLM 读图分析（cad-analysis.source=llm）。先 derive_cad_semantics 并汇报，再建模",
      };
    }
  }
  // Refresh brief with semantics before modeling
  await runCadAnalyzeBrief({
    img2Root: params.img2Root,
    caseDir,
    requireSemantics: true,
  });
  const gen = await runExteriorGenerate({
    img2Root: params.img2Root,
    caseDir,
  });
  if (gen.code !== 0) {
    return {
      ok: false,
      wallCount: Number(man?.wallCount) || 0,
      clusterCount: clusters?.clusterCount || 0,
      defaultClusterId: clusters?.defaultClusterId || null,
      bbox: man?.bbox || null,
      scriptPath: null,
      dxfPath: null,
      previewPath: null,
      glbPath: null,
      glbOk: false,
      error: gen.stderr.slice(0, 1500) || gen.stdout.slice(0, 1500),
      stdout: gen.stdout,
      stderr: gen.stderr,
    };
  }
  const scriptPath = path.join(caseDir, "scripts", "build_scene.py");
  const dxfPath = path.join(caseDir, "cad", "source.dxf");
  const previewPath = path.join(caseDir, "renders", "cad-preview.png");
  return finishWithBlender({
    img2Root: params.img2Root,
    caseDir,
    man,
    clusters,
    scriptPath,
    dxfPath,
    previewPath,
    runBlender: params.runBlender !== false,
    stdout: gen.stdout,
    stderr: gen.stderr,
  });
}

async function finishWithBlender(params: {
  img2Root: string;
  caseDir: string;
  man: CadManifest | null;
  clusters: ReturnType<typeof readCadClusters>;
  scriptPath: string;
  dxfPath: string;
  previewPath: string;
  runBlender: boolean;
  stdout: string;
  stderr: string;
}): Promise<CadPipelineResult> {
  const {
    img2Root,
    caseDir,
    man,
    clusters,
    scriptPath,
    dxfPath,
    previewPath,
    runBlender,
  } = params;
  let glbOk = false;
  let glbPath: string | null = path.join(caseDir, "exports", "model.glb");
  let stdout = params.stdout;
  let stderr = params.stderr;

  if (runBlender) {
    try {
      const built = await runBlenderCaseBuild({
        caseDir,
        timeoutMs: 300_000,
      });
      glbOk = Boolean(built.ok && built.glbExists);
      stdout += "\n" + built.stdout;
      stderr += "\n" + built.stderr;
      if (!glbOk) {
        return {
          ok: false,
          wallCount: Number(man?.wallCount) || 0,
          clusterCount: clusters?.clusterCount || 0,
          defaultClusterId: clusters?.defaultClusterId || null,
          bbox: man?.bbox || null,
          scriptPath: fs.existsSync(scriptPath) ? scriptPath : null,
          dxfPath: fs.existsSync(dxfPath) ? dxfPath : null,
          previewPath: fs.existsSync(previewPath) ? previewPath : null,
          glbPath,
          glbOk: false,
          error: `Blender 导出失败: ${(built.stderr || built.stdout).slice(0, 1200)}`,
          stdout,
          stderr,
        };
      }
    } catch (err) {
      return {
        ok: false,
        wallCount: Number(man?.wallCount) || 0,
        clusterCount: clusters?.clusterCount || 0,
        defaultClusterId: clusters?.defaultClusterId || null,
        bbox: man?.bbox || null,
        scriptPath: fs.existsSync(scriptPath) ? scriptPath : null,
        dxfPath: fs.existsSync(dxfPath) ? dxfPath : null,
        previewPath: fs.existsSync(previewPath) ? previewPath : null,
        glbPath,
        glbOk: false,
        error: err instanceof Error ? err.message : String(err),
        stdout,
        stderr,
      };
    }
  } else {
    glbPath = fs.existsSync(glbPath!) ? glbPath : null;
    glbOk = Boolean(glbPath && fs.statSync(glbPath).size >= 200);
  }

  // Verify against drawing brief after model (+ optional GLB)
  try {
    const v = await runCadVerify({ img2Root, caseDir });
    stdout += "\n" + v.stdout;
    stderr += "\n" + v.stderr;
  } catch {
    /* non-fatal; inspect will flag missing verify */
  }

  const inspect = inspectCadCase(caseDir);
  if (inspect.ok || glbOk) {
    writeCadPipelineStatus(caseDir, {
      wallCount: Number(man?.wallCount) || 0,
      glbOk: Boolean(glbOk && inspect.verifyOk !== false),
      phase: inspect.ok ? "verify" : "model",
      clusterCount: clusters?.clusterCount || 0,
      selectedClusterId: inspect.selectedClusterId,
    });
  }
  return {
    ok: inspect.ok,
    needsSemantics: false,
    wallCount: Number(man?.wallCount) || 0,
    clusterCount: clusters?.clusterCount || 0,
    defaultClusterId: clusters?.defaultClusterId || null,
    bbox: man?.bbox || null,
    scriptPath: fs.existsSync(scriptPath) ? scriptPath : null,
    dxfPath: fs.existsSync(dxfPath) ? dxfPath : null,
    previewPath: fs.existsSync(previewPath) ? previewPath : null,
    glbPath,
    glbOk,
    stdout,
    stderr,
  };
}

export function writeCadPipelineStatus(
  caseDirPath: string,
  info: {
    wallCount: number;
    glbOk: boolean;
    phase?: string;
    clusterCount?: number;
    selectedClusterId?: string | null;
  },
): void {
  const dir = path.resolve(caseDirPath);
  const phase = info.phase || (info.glbOk ? "verify" : "analyze");
  const label =
    phase === "analyze" || phase === "need-semantics"
      ? `CAD Analyze · 待语义/简报`
      : phase === "model"
        ? `CAD Model · ${info.selectedClusterId || "brief"}`
        : info.glbOk
          ? `CAD Verify 通过 · ${info.selectedClusterId || "brief"}`
          : `CAD · ${phase}`;
  const passOrder = ["cad-analyze", "cad-model", "cad-verify"];
  const currentPass =
    phase === "analyze" || phase === "need-semantics"
      ? "cad-analyze"
      : phase === "model"
        ? "cad-model"
        : "cad-verify";
  const completedPasses =
    phase === "analyze" || phase === "need-semantics"
      ? (["cad-analyze"] as string[])
      : phase === "model"
        ? (["cad-analyze", "cad-model"] as string[])
        : info.glbOk
          ? (["cad-analyze", "cad-model", "cad-verify"] as string[])
          : (["cad-analyze", "cad-model"] as string[]);
  const payload = {
    version: 1,
    factoryRevision: 0,
    passOrder,
    currentPass,
    completedPasses,
    lastCompletedPass: completedPasses[completedPasses.length - 1] || "cad-analyze",
    previewPass: "cad-verify",
    cameraLocked: true,
    gateFailed: phase === "analyze" || phase === "need-semantics",
    statusLabel: label,
    note: "cad2blender Analyze→Model→Verify",
    updatedAt: new Date().toISOString(),
  };
  try {
    fs.writeFileSync(
      path.join(dir, "pipeline-status.json"),
      JSON.stringify(payload, null, 2),
      "utf8",
    );
    fs.mkdirSync(path.join(dir, "reviews"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "reviews", "pipeline-status.json"),
      JSON.stringify(payload, null, 2),
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "reviews", "sculpt-pass.json"),
      JSON.stringify(
        {
          schema: "img2thingjs.sculpt-pass.v1",
          sculptPass: "cad-structure",
          updatedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      "utf8",
    );
  } catch {
    /* non-fatal */
  }
}

/** Rasterize CAD to a temp PNG for createProject reference requirement. */
export async function cadPreviewPng(params: {
  img2Root: string;
  cadAbsPath: string;
  outPng: string;
}): Promise<string> {
  const tmpCase = path.join(
    path.dirname(params.outPng),
    `_cad_preview_${Date.now()}`,
  );
  fs.mkdirSync(tmpCase, { recursive: true });
  try {
    const r = await runCadPipeline({
      img2Root: params.img2Root,
      caseDir: tmpCase,
      cadAbsPath: params.cadAbsPath,
      runBlender: false,
    });
    const preview = r.previewPath;
    if (!preview || !fs.existsSync(preview)) {
      const placeholder = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64",
      );
      fs.mkdirSync(path.dirname(params.outPng), { recursive: true });
      fs.writeFileSync(params.outPng, placeholder);
      return params.outPng;
    }
    fs.mkdirSync(path.dirname(params.outPng), { recursive: true });
    fs.copyFileSync(preview, params.outPng);
    return params.outPng;
  } finally {
    try {
      fs.rmSync(tmpCase, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

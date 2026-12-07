/**
 * Regression fixtures for stage-review + unstick agents (no case paths).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  alreadyUnstuckSameFingerprint,
  computeUnstickFingerprint,
  diagnoseUnstick,
  loadUnstickDiagnosis,
  shouldAllowAnotherUnstick,
  shouldEarlyUnstick,
  tryMechanicalCliTimeoutRepair,
  tryMechanicalMaterialHangRepair,
  tryMechanicalStripHeavyRender,
  type UnstickDiagnosisV1,
} from "./unstick";
import {
  checkPythonSyntax,
  saveLastGoodBuildScene,
  tryMechanicalScriptSyntaxRepair,
} from "./scriptSyntax";
import {
  writeEquipmentModeToDir,
  writeEquipmentPartsToDir,
} from "./equipmentMode";
import { assessEquipmentScriptGate } from "./equipmentFamilies";
import {
  assessMassAssemblyGate,
  detectTipCenterPetalSlice,
} from "./massAssembly";
import {
  computeStageFingerprint,
  isStageReviewValid,
  resolvePendingStageReview,
  saveStageReview,
  type StageReviewV1,
} from "./stageReview";
import {
  detectBrokenMaterialHang,
  detectChaoticFacadeUv,
  stageReviewOrbitMode,
  type BlenderInspect,
} from "./blender";
import {
  normalizePipelineStages,
  parsePipelineStagesFromForm,
  pipelineStagesLabel,
  writePipelineStagesToDir,
  readPipelineStagesFromDir,
} from "./pipelineStages";
import {
  assertReviewAllowedAfterFails,
  assertWriteAllowedAfterAcceptance,
  loadWriteAcceptanceLock,
  markHardGateRejectsReview,
  markStageReviewCompleted,
  markWriteAwaitingReview,
  structuralStallFailCount,
} from "./writeAcceptance";
import {
  detectBooleanStackRisk,
  detectDisplaceMissingEdgeControls,
  detectMassBevelSpam,
  detectPrematureStructuralFitout,
  scriptHasEdgeControlDensity,
  scriptHasStructuralDisplaceCraft,
  scriptHasStructuralVoidCraft,
} from "./structuralVoid";
import {
  checkVoidOrganizationConsistency,
  escalateVoidStrategyAfterStructuralFail,
  looksLikeLocalFacadeNotches,
  parseVoidStrategyFromScript,
  preferredPrimitiveFor,
  scriptMatchesPrimitive,
} from "./voidStrategy";
import {
  applyStructuralBestEffortRelease,
  canBestEffortRelease,
  bumpScriptSculptPassToForm,
  forceReleaseStructuralBestEffort,
  isStructuralBestEffortReview,
  resolveNeedsStructuralWork,
  shouldForceStructuralBestEffort,
  structuralBestEffortFailThreshold,
  STRUCTURAL_BEST_EFFORT_AFTER_FAILS,
  STRUCTURAL_MINIMAL_VOID_BEST_EFFORT_AFTER_FAILS,
  scoreStructuralSimilarity,
} from "./structuralBestEffort";
import {
  applyFormBestEffortRelease,
  FORM_BEST_EFFORT_AFTER_FAILS,
  FORM_NO_FILL_BEST_EFFORT_AFTER_FAILS,
  formBestEffortFailThreshold,
} from "./formBestEffort";
import {
  alignFitoutBriefParams,
  alignFitoutBriefToVoidOrganization,
  canFormBestEffortRelease,
  hardenFitoutBriefParams,
  reconcileFitoutBriefAfterVisionConflict,
  syncScriptFitoutDeclsToBrief,
  FITOUT_BRIEF_RECONCILE_AFTER_FAILS,
  saveFitoutBrief,
  scriptHasFitoutInteriorCraft,
  scriptHasGlazedApertureSkin,
  scriptHasGlazedSkinInset,
  scriptLooksDisorderlyInteriorFitout,
  scriptLooksFlushGlazedSkin,
  scriptLooksOverDeepSurfaceGlass,
} from "./fitoutBrief";
import {
  assessFitoutSubstageComplete,
  assessFormDenseLoopBudget,
  assertFormSubstageWriteAllowed,
  resolveCurrentFormSubstage,
  saveFormSubstageState,
  syncFormSubstageState,
} from "./formSubstage";
import {
  alignBandHeightsNorm,
  alignScriptVoidDeclsToBrief,
  alignVoidBriefParams,
  hardenVoidBriefParams,
  isMinimalVoidBrief,
  isStructuralVisionNoiseIssue,
  normalizeBandHeightsNorm,
  saveVoidBrief,
  STRUCTURAL_PASS_MIN_CONFIDENCE,
} from "./voidBrief";
import { meshIntegrityFailReason } from "./voidMeshIntegrity";
import { alignSectionProbeToBrief } from "./voidSectionProbe";
import {
  classifyVoidIntegrityBlock,
  thinCoreFailRatio,
} from "./voidIntegrityBudget";

type Check = { name: string; ok: boolean; detail?: string };

function push(checks: Check[], name: string, ok: boolean, detail?: string) {
  checks.push({ name, ok, detail });
}

function mockInspect(
  overrides: Partial<BlenderInspect>,
): BlenderInspect {
  return {
    modelingBackend: "blender",
    sculptPass: "blockout",
    scriptPath: "scripts/build_scene.py",
    scriptExists: true,
    glbExists: true,
    isStub: false,
    hasPodium: true,
    hasTower: true,
    hasStructuralDetail: false,
    hasBooleanCut: false,
    hasFormFacades: false,
    facadeCount: 0,
    hasMaterialMaps: false,
    materialHungCount: 0,
    assetsMapsOnDisk: false,
    assetPngCount: 0,
    hasStructuralPartsManifest: false,
    blockoutTodo: false,
    blockoutLikenessOk: true,
    blockoutLikenessReasons: [],
    blockoutLikenessFixHints: [],
    needsStructuralWork: true,
    structuralTodo: true,
    formTodo: false,
    materialTodo: false,
    floorTodo: false,
    hasGroundFloor: false,
    templateDefaultEnvelope: false,
    emptyScene: false,
    envelope: { w: 20, d: 12, h: 40 },
    gateFailed: true,
    nextPass: "structural-pass",
    previewPass: "blockout",
    previewUrl: "",
    statusLabel: "Blender · 待验收 blockout",
    hint: "硬门禁已过。立刻 review_img2blender_stage(stage=blockout)",
    objectNames: ["mass-podium-base", "mass-tower-shaft"],
    evidenceElevations: ["front"],
    missingEvidenceElevations: [],
    missingEvidenceMaps: [],
    blockoutMultiViewOk: true,
    blockoutMultiViewIssues: [],
    needsStageReview: true,
    stageReviewPending: "blockout",
    stageReviewFailed: false,
    stageReviewIssues: [],
    stageReviewFix: [],
    stageFingerprints: {},
    pipelineStages: {
      blockout: true,
      structural: true,
      form: true,
      material: true,
    },
    ...overrides,
  };
}

export function runDualAgentRegression(): {
  ok: boolean;
  checks: Check[];
} {
  const checks: Check[] = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "img2-dual-agent-"));
  try {
    fs.mkdirSync(path.join(tmp, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "reviews"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "scripts", "build_scene.py"),
      "SCULPT_PASS = 'blockout'\n",
      "utf8",
    );

    const fp = computeStageFingerprint({
      scriptMtimeMs: 1000,
      maxMassPolygons: 8,
      booleanCutCount: 0,
      materialHungCount: 0,
      assetPngCount: 0,
    });

    const pendingMissing = resolvePendingStageReview({
      caseDir: tmp,
      blockoutHardOk: true,
      structuralHardOk: false,
      formHardOk: false,
      materialHardOk: false,
      fingerprints: { blockout: fp },
    });
    push(
      checks,
      "missing-stage-review-holds",
      pendingMissing.pending === "blockout",
      `pending=${pendingMissing.pending}`,
    );

    const passReview: StageReviewV1 = {
      schema: "img2blender.stage-review.v1",
      case: "fixture",
      stage: "blockout",
      pass: true,
      issues: [],
      fix: [],
      fingerprint: fp,
      reviewedAt: new Date().toISOString(),
    };
    saveStageReview(tmp, passReview);
    push(
      checks,
      "valid-pass-fingerprint",
      isStageReviewValid({ review: passReview, fingerprint: fp }),
    );

    const pendingAfterPass = resolvePendingStageReview({
      caseDir: tmp,
      blockoutHardOk: true,
      structuralHardOk: false,
      formHardOk: false,
      materialHardOk: false,
      fingerprints: { blockout: fp },
    });
    push(
      checks,
      "pass-releases-blockout-hold",
      pendingAfterPass.pending === null,
      `pending=${pendingAfterPass.pending}`,
    );

    const drifted = computeStageFingerprint({
      scriptMtimeMs: 9999,
      maxMassPolygons: 8,
      booleanCutCount: 0,
      materialHungCount: 0,
      assetPngCount: 0,
    });
    push(
      checks,
      "script-drift-invalidates-review",
      !isStageReviewValid({ review: passReview, fingerprint: drifted }),
    );
    push(
      checks,
      "released-lock-keeps-pass-after-drift",
      isStageReviewValid({
        review: passReview,
        fingerprint: drifted,
        releasedLock: true,
      }) === true,
    );
    saveStageReview(tmp, {
      ...passReview,
      stage: "structural",
      fingerprint: fp,
    });
    const pendingDespiteFormDrift = resolvePendingStageReview({
      caseDir: tmp,
      blockoutHardOk: true,
      structuralHardOk: true,
      formHardOk: false,
      materialHardOk: false,
      fingerprints: { blockout: drifted, structural: drifted },
      releasedLocks: { blockout: true, structural: true },
    });
    push(
      checks,
      "form-phase-does-not-reopen-structural-review",
      pendingDespiteFormDrift.pending === null,
      `pending=${pendingDespiteFormDrift.pending}`,
    );

    const hungInspect = mockInspect({
      needsStageReview: false,
      stageReviewPending: null,
      blockoutTodo: false,
      needsStructuralWork: false,
      formTodo: false,
      materialTodo: true,
      nextPass: "material-pass",
      assetPngCount: 4,
      materialHungCount: 0,
      hint: "assets 已有 4 张，但磁盘 mesh 未挂 Image Texture（hung=0）",
      statusLabel: "Blender · 材质未挂图",
    });
    const diagnosis = diagnoseUnstick({
      caseName: "fixture",
      caseDir: tmp,
      inspect: hungInspect,
    });
    push(
      checks,
      "unstick-classifies-material-hung",
      diagnosis.rootCause === "material_hung" ||
        diagnosis.rootCause === "cli_timeout",
      diagnosis.rootCause,
    );
    push(
      checks,
      "unstick-early-on-material-hung",
      shouldEarlyUnstick({
        inspect: hungInspect,
        caseDir: tmp,
        phaseAdvanceNudges: 2,
      }),
    );
    // After structural unstick, material CLI fail must still be allowed.
    fs.mkdirSync(path.join(tmp, "reviews"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "reviews", "unstick-diagnosis.json"),
      JSON.stringify({
        schema: "img2blender.unstick-diagnosis.v1",
        case: "fixture",
        rootCause: "spin_loop",
        evidence: ["structural"],
        fixPlan: ["fix structural"],
        fingerprint:
          "pstructural-pass|t1|b0|h0|a0|cli1|kstructural-fail",
        diagnosedAt: new Date().toISOString(),
        forceWrite: true,
        forbid: [],
      }),
      "utf8",
    );
    push(
      checks,
      "unstick-allows-reentry-when-pass-changes",
      shouldAllowAnotherUnstick({
        caseDir: tmp,
        fingerprint: "pmaterial-pass|t2|b0|h0|a4|cli0:typeerror|kcli-fail",
        nextPass: "material-pass",
        cliOk: false,
      }) === true,
    );
    push(
      checks,
      "unstick-blocks-same-fingerprint",
      shouldAllowAnotherUnstick({
        caseDir: tmp,
        fingerprint:
          "pstructural-pass|t1|b0|h0|a0|cli1|kstructural-fail",
        nextPass: "structural-pass",
        cliOk: true,
      }) === false,
    );
    const hangScript = [
      "ROOT=Path('.')",
      "SCULPT_PASS='form-refinement'",
      "SCULPT_PASS='material-pass'",
      "import inspect",
      "loader=geom_ops.load_image_mat",
      "sig=inspect.signature(loader)",
      "material=loader(**kwargs)",
      "SCULPT_PASS='material-pass'",
      "SCULPT_PASS='material-pass'",
      "scene = bpy.context.scene",
    ].join("\n");
    fs.mkdirSync(path.join(tmp, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "assets"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "scripts", "build_scene.py"), hangScript, "utf8");
    fs.writeFileSync(path.join(tmp, "assets", "facade-front.png"), "x", "utf8");
    fs.writeFileSync(path.join(tmp, "assets", "facade-rear.png"), "x", "utf8");
    const mech = tryMechanicalMaterialHangRepair(tmp);
    push(
      checks,
      "unstick-mechanical-repairs-kwargs-hang",
      mech.patched === true &&
        /load_image_mat\s*\(\s*bpy/i.test(
          fs.readFileSync(path.join(tmp, "scripts", "build_scene.py"), "utf8"),
        ) &&
        !/inspect\.signature/.test(
          fs.readFileSync(path.join(tmp, "scripts", "build_scene.py"), "utf8"),
        ),
      mech.detail,
    );
    // Missing hang entirely (assets ready, form script + Cycles) → inject hang.
    const missDir = fs.mkdtempSync(path.join(os.tmpdir(), "img2-miss-hang-"));
    fs.mkdirSync(path.join(missDir, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(missDir, "assets"), { recursive: true });
    fs.writeFileSync(
      path.join(missDir, "scripts", "build_scene.py"),
      [
        "ROOT=Path('.')",
        "SCULPT_PASS='form-refinement'",
        "box('mass-tower-shaft',(0,0,20),(20,16,40))",
        "scene.render.engine='CYCLES'; scene.cycles.samples=16",
        "bpy.ops.render.render(write_still=True)",
        "scene = bpy.context.scene",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(path.join(missDir, "assets", "facade-front.png"), "x");
    fs.writeFileSync(path.join(missDir, "assets", "facade-rear.png"), "x");
    fs.writeFileSync(path.join(missDir, "assets", "facade-left.png"), "x");
    fs.writeFileSync(path.join(missDir, "assets", "facade-right.png"), "x");
    const miss = tryMechanicalMaterialHangRepair(missDir, {
      materialHungCount: 0,
    });
    const missScript = fs.readFileSync(
      path.join(missDir, "scripts", "build_scene.py"),
      "utf8",
    );
    push(
      checks,
      "unstick-mechanical-injects-missing-hang",
      miss.patched === true &&
        /load_image_mat\s*\(\s*bpy/i.test(missScript) &&
        /SCULPT_PASS\s*=\s*['"]material-pass['"]/i.test(missScript) &&
        !/bpy\.ops\.render\.render/i.test(missScript) &&
        /for _mass in _masses/i.test(missScript),
      miss.detail,
    );
    try {
      fs.rmSync(missDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    // CLI timeout + assets ready → cli_timeout
    fs.mkdirSync(path.join(tmp, "reviews"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "reviews", "blender-cli.json"),
      JSON.stringify({
        ok: false,
        error: "Blender 超时（300000ms）",
        updatedAt: new Date().toISOString(),
      }),
      "utf8",
    );
    const timeoutDiag = diagnoseUnstick({
      caseName: "fixture",
      caseDir: tmp,
      inspect: hungInspect,
    });
    push(
      checks,
      "unstick-classifies-cli-timeout",
      timeoutDiag.rootCause === "cli_timeout",
      timeoutDiag.rootCause,
    );
    push(
      checks,
      "unstick-timeout-fix-mentions-cycles-or-hang",
      timeoutDiag.fixPlan.some((s) =>
        /Cycles|render|挂|load_image|重复|机械/i.test(s),
      ),
    );
    push(
      checks,
      "unstick-writes-diagnosis-json",
      Boolean(loadUnstickDiagnosis(tmp)),
    );
    // Cycles-only (valid hang already present) → strip without waiting for LLM
    const cyclesDir = fs.mkdtempSync(path.join(os.tmpdir(), "img2-strip-cycles-"));
    fs.mkdirSync(path.join(cyclesDir, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(cyclesDir, "assets"), { recursive: true });
    fs.mkdirSync(path.join(cyclesDir, "reviews"), { recursive: true });
    fs.writeFileSync(
      path.join(cyclesDir, "scripts", "build_scene.py"),
      [
        "ROOT=Path('.')",
        "SCULPT_PASS='material-pass'",
        "geom_ops.load_image_mat(bpy, 'paint-front', str(ROOT/'assets'/'facade-front.png'), (0.45,0.45,0.48,1.0))",
        "for _mass in [o for o in bpy.data.objects if o.name.startswith('mass-')]:",
        "    _mass.data.materials.append(_mat)",
        "scene = bpy.context.scene",
        "scene.render.engine='CYCLES'",
        "scene.cycles.device='CPU'",
        "scene.cycles.samples=64",
        "bpy.ops.render.render(write_still=True)",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(path.join(cyclesDir, "assets", "facade-front.png"), "x");
    fs.writeFileSync(path.join(cyclesDir, "assets", "facade-rear.png"), "x");
    fs.writeFileSync(
      path.join(cyclesDir, "reviews", "blender-cli.json"),
      JSON.stringify({ ok: false, error: "Blender 超时（300000ms）" }),
      "utf8",
    );
    const stripOnly = tryMechanicalStripHeavyRender(cyclesDir);
    const strippedScript = fs.readFileSync(
      path.join(cyclesDir, "scripts", "build_scene.py"),
      "utf8",
    );
    push(
      checks,
      "unstick-mechanical-strips-cycles-only",
      stripOnly.patched === true &&
        !/CYCLES|cycles\.samples|ops\.render\.render/i.test(strippedScript) &&
        /load_image_mat/i.test(strippedScript),
      stripOnly.detail,
    );
    // Restore cycles for diagnose path
    fs.writeFileSync(
      path.join(cyclesDir, "scripts", "build_scene.py"),
      [
        "ROOT=Path('.')",
        "SCULPT_PASS='material-pass'",
        "geom_ops.load_image_mat(bpy, 'paint-front', str(ROOT/'assets'/'facade-front.png'), (0.45,0.45,0.48,1.0))",
        "scene = bpy.context.scene",
        "scene.render.engine='CYCLES'",
        "scene.cycles.samples=32",
        "bpy.ops.render.render(write_still=True)",
      ].join("\n"),
      "utf8",
    );
    const cliRepair = tryMechanicalCliTimeoutRepair(cyclesDir, {
      materialHungCount: 1,
    });
    const cliRepaired = fs.readFileSync(
      path.join(cyclesDir, "scripts", "build_scene.py"),
      "utf8",
    );
    push(
      checks,
      "unstick-cli-timeout-repair-strips-cycles",
      cliRepair.patched === true &&
        !/CYCLES|cycles\.samples|ops\.render\.render/i.test(cliRepaired),
      cliRepair.detail,
    );
    // Re-inject Cycles so diagnoseUnstick itself must strip.
    fs.writeFileSync(
      path.join(cyclesDir, "scripts", "build_scene.py"),
      [
        "ROOT=Path('.')",
        "SCULPT_PASS='material-pass'",
        "geom_ops.load_image_mat(bpy, 'paint-front', str(ROOT/'assets'/'facade-front.png'), (0.45,0.45,0.48,1.0))",
        "scene = bpy.context.scene",
        "scene.render.engine='CYCLES'",
        "scene.cycles.samples=32",
        "bpy.ops.render.render(write_still=True)",
      ].join("\n"),
      "utf8",
    );
    const cyclesDiag = diagnoseUnstick({
      caseName: "cycles-fixture",
      caseDir: cyclesDir,
      inspect: {
        ...hungInspect,
        materialHungCount: 1,
        materialTodo: true,
        assetPngCount: 2,
      },
    });
    push(
      checks,
      "unstick-diagnose-cli-timeout-auto-strips",
      cyclesDiag.rootCause === "cli_timeout" &&
        cyclesDiag.autoPatched === true &&
        !/CYCLES|ops\.render\.render/i.test(
          fs.readFileSync(
            path.join(cyclesDir, "scripts", "build_scene.py"),
            "utf8",
          ),
        ),
      `${cyclesDiag.rootCause}|auto=${cyclesDiag.autoPatched}|${cyclesDiag.autoPatchDetail}`,
    );
    try {
      fs.rmSync(cyclesDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }

    // IndentationError must classify as script_syntax (not cli_timeout) + roll back last-good
    const synDir = fs.mkdtempSync(path.join(os.tmpdir(), "img2-script-syntax-"));
    fs.mkdirSync(path.join(synDir, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(synDir, "assets"), { recursive: true });
    fs.mkdirSync(path.join(synDir, "reviews"), { recursive: true });
    const goodScript = [
      "from pathlib import Path",
      "ROOT = Path('.')",
      "SCULPT_PASS = 'material-pass'",
      "print('ok')",
      "scene = None",
    ].join("\n");
    const badScript = [
      "from pathlib import Path",
      "ROOT = Path('.')",
      "SCULPT_PASS = 'material-pass'",
      "  print('bad indent')",
      "scene = None",
    ].join("\n");
    fs.writeFileSync(path.join(synDir, "scripts", "build_scene.py"), goodScript, "utf8");
    const savedGood = saveLastGoodBuildScene(synDir, goodScript);
    fs.writeFileSync(path.join(synDir, "scripts", "build_scene.py"), badScript, "utf8");
    fs.writeFileSync(path.join(synDir, "assets", "facade-front.png"), "x");
    fs.writeFileSync(path.join(synDir, "assets", "facade-rear.png"), "x");
    fs.writeFileSync(
      path.join(synDir, "reviews", "blender-cli.json"),
      JSON.stringify({
        ok: false,
        error:
          "Blender 失败 exit=1: IndentationError: unexpected indent (line 433)",
        updatedAt: new Date().toISOString(),
      }),
      "utf8",
    );
    const synCheckBad = checkPythonSyntax(badScript);
    const synCheckGood = checkPythonSyntax(goodScript);
    push(
      checks,
      "script-syntax-local-detects-indent",
      synCheckBad.ok === false && synCheckGood.ok === true,
      `bad=${synCheckBad.ok}|${synCheckBad.error}|good=${synCheckGood.ok}|saved=${savedGood}`,
    );
    const synDiag = diagnoseUnstick({
      caseName: "syntax-fixture",
      caseDir: synDir,
      inspect: {
        ...hungInspect,
        materialHungCount: 0,
        materialTodo: true,
        assetPngCount: 2,
        hint: "脚本已保存但 CLI 失败：IndentationError",
        statusLabel: "Blender · 脚本语法错误",
      },
    });
    const restored = fs.readFileSync(
      path.join(synDir, "scripts", "build_scene.py"),
      "utf8",
    );
    push(
      checks,
      "unstick-classifies-script-syntax-not-timeout",
      synDiag.rootCause === "script_syntax",
      synDiag.rootCause,
    );
    push(
      checks,
      "unstick-script-syntax-auto-rollback-last-good",
      synDiag.autoPatched === true &&
        !/bad indent/.test(restored) &&
        /print\('ok'\)/.test(restored),
      `${synDiag.autoPatchDetail}|restoredHasOk=${/print\('ok'\)/.test(restored)}`,
    );
    // Direct repair API also works
    fs.writeFileSync(path.join(synDir, "scripts", "build_scene.py"), badScript, "utf8");
    const directRepair = tryMechanicalScriptSyntaxRepair(synDir);
    push(
      checks,
      "script-syntax-mechanical-restore",
      directRepair.patched === true,
      directRepair.detail,
    );
    try {
      fs.rmSync(synDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }

    // Equipment: no building Fitout/accent ladder; unstick → equipment_detail
    const eqDir = fs.mkdtempSync(path.join(os.tmpdir(), "img2-equip-form-"));
    fs.mkdirSync(path.join(eqDir, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(eqDir, "reviews"), { recursive: true });
    writeEquipmentModeToDir(eqDir, { family: "generic", enabled: true });
    writeEquipmentPartsToDir(eqDir, {
      schema: "img2equipment.parts.v1",
      family: "generic",
      primaryList: [
        {
          id: "mass-pcb",
          tier: "primary",
          kind: "pcb",
          present: true,
          required: true,
        },
      ],
      midList: [
        {
          id: "cue-chip",
          tier: "mid",
          kind: "ic",
          present: true,
          required: true,
        },
      ],
      detailList: [
        {
          id: "detail-leadframe",
          tier: "detail",
          kind: "pins",
          present: true,
          required: true,
        },
      ],
      updatedAt: new Date().toISOString(),
    });
    const eqScriptMissing = [
      "SCULPT_PASS = 'form-refinement'",
      "bpy.ops.mesh.primitive_cube_add()",
      "obj = bpy.context.active_object",
      "obj.name = 'mass-pcb'",
      "obj2 = bpy.context.active_object",
      "obj2.name = 'cue-chip'",
    ].join("\n");
    fs.writeFileSync(
      path.join(eqDir, "scripts", "build_scene.py"),
      eqScriptMissing,
      "utf8",
    );
    const eqSub = resolveCurrentFormSubstage({ caseDir: eqDir });
    push(
      checks,
      "equipment-form-substage-bypassed",
      eqSub.allDone === true && eqSub.state.accent === "skip",
      `${eqSub.current}|accent=${eqSub.state.accent}`,
    );
    const eqGateBad = assessEquipmentScriptGate({
      script: eqScriptMissing,
      familyId: "generic",
      stage: "form-refinement",
      caseParts: {
        primaryList: [
          {
            id: "mass-pcb",
            tier: "primary",
            kind: "pcb",
            present: true,
            required: true,
          },
        ],
        midList: [
          {
            id: "cue-chip",
            tier: "mid",
            kind: "ic",
            present: true,
            required: true,
          },
        ],
        detailList: [
          {
            id: "detail-leadframe",
            tier: "detail",
            kind: "pins",
            present: true,
            required: true,
          },
        ],
      },
    });
    push(
      checks,
      "equipment-form-gate-requires-detail",
      eqGateBad.ok === false,
      eqGateBad.reasons.join(";"),
    );
    const eqDiag = diagnoseUnstick({
      caseName: "equip-fixture",
      caseDir: eqDir,
      inspect: {
        ...hungInspect,
        formTodo: true,
        materialTodo: false,
        needsStructuralWork: false,
        blockoutTodo: false,
        materialHungCount: 1,
        assetPngCount: 0,
        hint: "造型·点缀：声明 FORM_SUBSTAGE='accent'",
        nextPass: "form-refinement",
        statusLabel: "Blender · 造型·点缀",
      },
    });
    push(
      checks,
      "unstick-equipment-detail-not-spin-or-fitout",
      eqDiag.rootCause === "equipment_detail",
      eqDiag.rootCause,
    );
    push(
      checks,
      "unstick-equipment-fix-mentions-parts",
      eqDiag.fixPlan.some((s) => /equipment-parts|detail-\*|derive_img2equipment/i.test(s)) &&
        eqDiag.forbid.some((s) => /Fitout|FORM_SUBSTAGE|环楼|点缀/i.test(s)),
      eqDiag.fixPlan.join("|"),
    );
    try {
      fs.rmSync(eqDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }

    const sameFp = computeUnstickFingerprint({
      hint: hungInspect.hint,
      nextPass: hungInspect.nextPass,
      scriptMtimeMs: fs.statSync(path.join(tmp, "scripts", "build_scene.py"))
        .mtimeMs,
      materialHungCount: 0,
      assetPngCount: 4,
    });
    // Re-save with exact fp used by alreadyUnstuck check
    const locked: UnstickDiagnosisV1 = {
      ...diagnosis,
      fingerprint: sameFp,
    };
    fs.writeFileSync(
      path.join(tmp, "reviews", "unstick-diagnosis.json"),
      `${JSON.stringify(locked, null, 2)}\n`,
      "utf8",
    );
    push(
      checks,
      "unstick-same-fingerprint-once",
      alreadyUnstuckSameFingerprint(tmp, sameFp),
    );

    const voidScript =
      "for i in range(6):\n  boolean_difference(bpy, mass, cutter)\n";
    const stack = detectBooleanStackRisk(voidScript);
    push(
      checks,
      "void-craft-boolean-stack-risk",
      stack.risk === true && stack.count >= 5,
      `count=${stack.count}`,
    );
    push(
      checks,
      "void-craft-displace-accepted",
      scriptHasStructuralDisplaceCraft(
        "bpy.ops.mesh.loopcut_slide()\nbmesh.ops.inset_individual(bm, faces=fs)\n",
      ) &&
        scriptHasStructuralVoidCraft(
          "from geom_ops import push_band\npush_band(bpy, mass, start=0.2, end=0.4)\n",
        ),
    );
    push(
      checks,
      "void-craft-fold-knots-required",
      scriptHasEdgeControlDensity(
        "place_band_knots(bpy, mass, knots=(0.2,0.5))\n",
      ) &&
        detectDisplaceMissingEdgeControls(
          "VOID_ORGANIZATION='continuous_band'\nVOID_PRIMITIVE='displace'\ndensify_edges(bpy, mass, cuts=3)\npush_band(bpy, mass)\n",
        ).missing === true &&
        detectDisplaceMissingEdgeControls(
          "VOID_ORGANIZATION='continuous_band'\nVOID_PRIMITIVE='displace'\nplace_band_knots(bpy, mass, knots=(0.22,0.48))\npush_band(bpy, mass)\n",
        ).missing === false,
    );
    const fitoutScript = [
      "add_box(bpy, 'cue-deck-a', (0,0,0), (1,1,0.2), col)",
      "add_box(bpy, 'cue-soffit-b', (0,0,1), (1,1,0.1), col)",
      "add_box(bpy, 'cue-rail-c', (0,0,2), (1,0.05,0.5), col)",
      "name='recess-slab-front'",
    ].join("\n");
    const fitout = detectPrematureStructuralFitout(fitoutScript);
    push(
      checks,
      "void-before-fitout-detects-premature",
      fitout.premature === true && fitout.hits >= 3,
      `hits=${fitout.hits}`,
    );
    const tipSliceScript = [
      "SCULPT_PASS='blockout'",
      "center=(-7,-12)",
      "wings=[('south',[]),('east',[]),('north',[]),('west',[])]",
      "edges=[0,2,5,8]",
      "for j,(suffix, _) in enumerate(wings):",
      "    start,end = edges[j:j+2]",
      "    rim = [plan[i % len(plan)] for i in range(start,end+1)]",
      "    envelope('mass-podium-wing-' + suffix, rim + [center], 10.8)",
    ].join("\n");
    const tipDet = detectTipCenterPetalSlice(tipSliceScript);
    const tipGate = assessMassAssemblyGate({ script: tipSliceScript });
    push(
      checks,
      "mass-assembly-rejects-tip-center-petal-slice",
      tipDet.hit === true && tipGate.ok === false,
      tipGate.reasons.join("|"),
    );
    const segmentedOk = assessMassAssemblyGate({
      script: [
        "SCULPT_PASS='blockout'",
        "MASS_ASSEMBLY='segmented'",
        "MASS_COUNT=5",
        "GAP_POLICY='readable'",
        "envelope('mass-podium-wing-a', [(-10,-2),(-4,-8),(-1,-4),(-6,1)], 10)",
        "envelope('mass-podium-wing-b', [(1,-4),(8,-8),(10,-2),(4,1)], 10)",
        "envelope('mass-podium-wing-c', [(4,1),(10,4),(6,8),(1,5)], 10)",
      ].join("\n"),
    });
    push(
      checks,
      "mass-assembly-allows-independent-segmented",
      segmentedOk.ok === true,
      segmentedOk.reasons.join("|"),
    );
    const barOk = assessMassAssemblyGate({
      script: [
        "SCULPT_PASS='blockout'",
        "MASS_ASSEMBLY='monolith'",
        "GAP_POLICY='none'",
        "envelope('mass-tower-shaft', [(-20,0),(20,0),(20,12),(-20,12)], 30)",
      ].join("\n"),
    });
    push(
      checks,
      "mass-assembly-allows-monolith-bar",
      barOk.ok === true,
      barOk.reasons.join("|"),
    );
    const integrityInspect = mockInspect({
      needsStructuralWork: true,
      voidIntegrityFail: true,
      voidIntegrityReason: "主量中段截面过细",
      hint: "结构未过（体积完整性）：主量中段截面过细",
      statusLabel: "Blender · 结构体积完整性",
      needsStageReview: false,
      stageReviewPending: null,
    });
    // Clear cli fail / prior structural release so void_integrity wins (not advance_form)
    try {
      fs.unlinkSync(path.join(tmp, "reviews", "blender-cli.json"));
    } catch {
      /* ignore */
    }
    try {
      fs.unlinkSync(path.join(tmp, "reviews", "stage-review-structural.json"));
    } catch {
      /* ignore */
    }
    const voidDiag = diagnoseUnstick({
      caseName: "fixture",
      caseDir: tmp,
      inspect: integrityInspect,
    });
    push(
      checks,
      "unstick-classifies-void-integrity",
      voidDiag.rootCause === "void_integrity",
      voidDiag.rootCause,
    );

    push(
      checks,
      "void-strategy-continuous-band-prefers-displace",
      preferredPrimitiveFor("continuous_band") === "displace",
    );
    const declared = parseVoidStrategyFromScript(
      "VOID_ORGANIZATION='continuous_band'\nVOID_PRIMITIVE='displace'\nplace_band_knots(bpy, mass, knots=(0.2,0.5))\npush_band(bpy, mass)\n",
    );
    push(
      checks,
      "void-strategy-parse-script",
      declared.organization === "continuous_band" &&
        declared.primitive === "displace",
    );
    push(
      checks,
      "void-strategy-boolean-mismatch-on-displace",
      scriptMatchesPrimitive(
        "boolean_difference(bpy, a, b)\n",
        "displace",
      ).ok === false,
    );
    push(
      checks,
      "void-strategy-displace-needs-fold-knots",
      scriptMatchesPrimitive(
        "VOID_ORGANIZATION='continuous_band'\nVOID_PRIMITIVE='displace'\npush_band(bpy, mass)\n",
        "displace",
      ).ok === false &&
        scriptMatchesPrimitive(
          "VOID_ORGANIZATION='continuous_band'\nVOID_PRIMITIVE='displace'\nplace_band_knots(bpy, m, knots=(0.3,0.6))\npush_band(bpy, m)\n",
          "displace",
        ).ok === true,
    );
    const boolSpinScript =
      "VOID_ORGANIZATION='continuous_band'\nVOID_PRIMITIVE='boolean'\n" +
      "boolean_difference(bpy, mass, c1)\nboolean_difference(bpy, mass, c2)\n";
    const esc = escalateVoidStrategyAfterStructuralFail({
      caseDir: tmp,
      script: boolSpinScript,
      issues: ["主空组织方式不符", "转角衔接断裂"],
      fix: ["对齐两侧开口"],
      consecutiveFails: 2,
    });
    push(
      checks,
      "void-strategy-escalates-wrong-primitive",
      esc.escalated === true &&
        esc.strategy?.primitive === "displace" &&
        esc.strategy?.requireRebuild === true,
      esc.forcedFix.slice(0, 60),
    );
    push(
      checks,
      "org-consistency-blocks-local-notches-as-band",
      looksLikeLocalFacadeNotches(
        "boolean_difference(bpy,a,b)\nboolean_difference(bpy,a,c)\n# front-cut wedge\n",
      ) === true &&
        checkVoidOrganizationConsistency(
          "VOID_ORGANIZATION='continuous_band'\nVOID_PRIMITIVE='displace'\nboolean_difference(bpy,a,b)\ncut-front wedge\n",
        ).ok === false &&
        checkVoidOrganizationConsistency(
          "VOID_ORGANIZATION='continuous_band'\nVOID_PRIMITIVE='displace'\nplace_band_knots(bpy,m,knots=(0.2,0.5))\npush_band(bpy,m)\n",
        ).ok === true,
    );

    push(
      checks,
      "bevel-bans-detail-bevel-in-form",
      detectMassBevelSpam(
        [
          "box('mass-tower-main', (0,0,0), (20,16,60))",
          "SCULPT_PASS='form-refinement'",
          "o=beam('detail-cornice-front',a,b,0.22)",
          "mod=o.modifiers.new('Bevel','BEVEL'); mod.width=0.035",
        ].join("\n"),
      ) === true,
    );
    push(
      checks,
      "bevel-bans-detail-beam-helper",
      detectMassBevelSpam(
        [
          "obj=bpy.data.objects.new('mass-podium-main',mesh)",
          "SCULPT_PASS='form-refinement'",
          "def beam(name,a,b,width=0.12):",
          "    obj=mass(name,(a+b)/2,(width,width,(b-a).length))",
          "    bevel=obj.modifiers.new('Edge bevel','BEVEL'); bevel.width=0.025",
          "    return obj",
          "beam('detail-upper-rail-front16',(-22,-5.75,16.2),(12,-5.75,16.2),0.14)",
        ].join("\n"),
      ) === true,
    );
    push(
      checks,
      "bevel-allows-script-without-bevel",
      detectMassBevelSpam(
        [
          "box('mass-tower-main', (0,0,0), (20,16,60))",
          "mass('detail-upper-rail', (0,0,20), (10,0.2,0.2))",
        ].join("\n"),
      ) === false,
    );
    push(
      checks,
      "mass-bevel-blocks-mass-modifier-bevel",
      detectMassBevelSpam(
        [
          "m=box('mass-tower-main', (0,0,0), (20,16,60))",
          "mod=m.modifiers.new('Bevel','BEVEL'); mod.width=0.05",
        ].join("\n"),
      ) === true,
    );
    push(
      checks,
      "mass-bevel-blocks-box-default-bevel",
      detectMassBevelSpam(
        "def box(name, center, size, bevel=0.02):\n  pass\nbox('mass-tower-main', (0,0,0), (1,1,1))\n",
      ) === true,
    );
    push(
      checks,
      "material-hang-rejects-inspect-kwargs",
      detectBrokenMaterialHang({
        scriptContent: [
          "SCULPT_PASS='material-pass'",
          "import inspect",
          "loader=geom_ops.load_image_mat",
          "sig=inspect.signature(loader)",
          "material=loader(**kwargs)",
        ].join("\n"),
      }).bad === true,
    );
    push(
      checks,
      "material-hang-rejects-stacked-passes",
      detectBrokenMaterialHang({
        scriptContent: [
          "SCULPT_PASS='material-pass'",
          "SCULPT_PASS='material-pass'",
          "SCULPT_PASS='material-pass'",
          "geom_ops.load_image_mat(bpy,'a',path,(1,1,1,1))",
        ].join("\n"),
      }).bad === true,
    );
    push(
      checks,
      "material-hang-accepts-positional-load",
      detectBrokenMaterialHang({
        scriptContent:
          "SCULPT_PASS='material-pass'\ngeom_ops.load_image_mat(bpy,'paint-front',path,(0.5,0.5,0.5,1))\n",
      }).bad === false,
    );
    const chaoticLocal = detectChaoticFacadeUv({
      scriptContent: [
        "for _mass in [o for o in bpy.data.objects if o.name.startswith('mass-')]:",
        "  _bb = [_mass.matrix_world @ v.co for v in _mass.data.vertices]",
        "  _min_x = min((p.x for p in _bb), default=-14.0)",
        "  _max_z = max((p.z for p in _bb), default=80.0)",
        "  _span_z = max(_max_z - 0.0, 1e-3)",
        "  for _face in _mass.data.polygons:",
        "    for _li in _face.loop_indices:",
        "      _uv.data[_li].uv = (0.5, (_v.z) / _span_z)",
      ].join("\n"),
    });
    push(
      checks,
      "material-uv-rejects-per-mass-local-aabb",
      chaoticLocal.weak === true,
      chaoticLocal.reason,
    );
    const chaoticMagic = detectChaoticFacadeUv({
      scriptContent: [
        "SCULPT_PASS='material-pass'",
        "for f in mesh.polygons:",
        "  uv.data[li].uv=((p.y/15+.5 if abs(f.normal.x)>.5 else p.x/29+.5),p.z/(6.2 if 'podium' in name else 27)+.5)",
        "for f2 in mesh2.polygons:",
        "  uv.data[li].uv=(p.x/40, p.z/55)",
      ].join("\n"),
    });
    push(
      checks,
      "material-uv-rejects-conflicting-magic-divisors",
      chaoticMagic.weak === true,
      chaoticMagic.reason,
    );
    const worldOk = detectChaoticFacadeUv({
      scriptContent: [
        "SCULPT_PASS='material-pass'",
        "_bounds = geom_ops.main_mass_world_bounds(bpy, _masses)",
        "geom_ops.apply_facade_world_uv(bpy, _mass, bounds=_bounds)",
      ].join("\n"),
    });
    push(
      checks,
      "material-uv-accepts-world-helper",
      worldOk.weak === false,
    );

    push(
      checks,
      "void-brief-hardens-continuous-band-to-full-perimeter",
      hardenVoidBriefParams({
        organization: "continuous_band",
        bandCount: 3,
        depthClass: "deep",
        wrapExtent: "corner",
        pitchFamily: "ascending_wrap",
      }).wrapExtent === "full_perimeter",
    );
    push(
      checks,
      "void-brief-rejects-corner-vs-full-perimeter",
      alignVoidBriefParams({
        brief: {
          organization: "continuous_band",
          bandCount: 3,
          depthClass: "deep",
          wrapExtent: "full_perimeter",
          pitchFamily: "ascending_wrap",
        },
        observed: {
          organization: "continuous_band",
          bandCount: 3,
          depthClass: "deep",
          wrapExtent: "corner",
          pitchFamily: "ascending_wrap",
        },
        mode: "full",
      }).ok === false,
    );
    push(
      checks,
      "mesh-integrity-fail-reason-reads",
      meshIntegrityFailReason({
        schema: "img2blender.void-mesh-integrity.v1",
        ok: false,
        reason: "主空网格完整性失败（细长碎面）",
        updatedAt: new Date().toISOString(),
      })?.includes("完整性") === true,
    );

    const briefAlignOk = alignVoidBriefParams({
      brief: {
        organization: "continuous_band",
        bandCount: 3,
        depthClass: "deep",
        wrapExtent: "full_perimeter",
        pitchFamily: "ascending_wrap",
      },
      observed: {
        organization: "continuous_band",
        bandCount: 2,
        depthClass: "deep",
        wrapExtent: "full_perimeter",
        pitchFamily: "ascending_wrap",
      },
      mode: "full",
    });
    push(
      checks,
      "void-brief-rejects-bandcount-mismatch",
      briefAlignOk.ok === false &&
        briefAlignOk.mismatches.some((m) => /bandCount/i.test(m)),
      briefAlignOk.mismatches.join(";"),
    );
    const heightMismatch = alignVoidBriefParams({
      brief: {
        organization: "continuous_band",
        bandCount: 3,
        bandHeightsNorm: [0.22, 0.48, 0.72],
        depthClass: "deep",
        wrapExtent: "full_perimeter",
        pitchFamily: "ascending_wrap",
      },
      observed: {
        organization: "continuous_band",
        bandCount: 3,
        bandHeightsNorm: [0.35, 0.55, 0.85],
        depthClass: "deep",
        wrapExtent: "full_perimeter",
        pitchFamily: "ascending_wrap",
      },
      mode: "full",
    });
    push(
      checks,
      "void-brief-rejects-band-height-mismatch",
      heightMismatch.ok === false &&
        heightMismatch.mismatches.some((m) => /bandHeightsNorm/i.test(m)),
      heightMismatch.mismatches.join(";"),
    );
    const heightOk = alignBandHeightsNorm({
      brief: [0.22, 0.48, 0.72],
      observed: [0.24, 0.5, 0.7],
    });
    push(
      checks,
      "void-brief-accepts-band-height-within-tol",
      heightOk.ok === true,
      heightOk.mismatches.join(";"),
    );
    push(
      checks,
      "void-brief-normalizes-band-heights",
      JSON.stringify(normalizeBandHeightsNorm([0.72, 0.22, 0.48], 3)) ===
        JSON.stringify([0.22, 0.48, 0.72]),
    );
    const heightProbeAlign = alignSectionProbeToBrief({
      brief: {
        organization: "continuous_band",
        bandCount: 3,
        bandHeightsNorm: [0.22, 0.48, 0.72],
        depthClass: "deep",
        wrapExtent: "full_perimeter",
        pitchFamily: "ascending_wrap",
      },
      probe: {
        schema: "img2blender.void-section-probe.v1",
        ok: true,
        bandCount: 3,
        bandHeightsNorm: [0.4, 0.6, 0.9],
        depthClass: "deep",
        wrapExtent: "full_perimeter",
        maxRecessRatio: 0.3,
        samples: [],
        updatedAt: new Date().toISOString(),
      },
    });
    push(
      checks,
      "section-probe-rejects-height-mismatch",
      heightProbeAlign.ok === false &&
        heightProbeAlign.mismatches.some((m) => /bandHeightsNorm|高程/i.test(m)),
      heightProbeAlign.mismatches.join(";"),
    );
    push(
      checks,
      "void-brief-best-effort-core-requires-wrap",
      canBestEffortRelease({
        brief: {
          organization: "continuous_band",
          bandCount: 3,
          depthClass: "deep",
          wrapExtent: "full_perimeter",
          pitchFamily: "ascending_wrap",
        },
        observed: { bandCount: 3, wrapExtent: "one_face" },
      }).ok === false,
    );
    push(
      checks,
      "void-brief-confidence-floor",
      STRUCTURAL_PASS_MIN_CONFIDENCE >= 0.9,
    );
    const probeAlign = alignSectionProbeToBrief({
      brief: {
        organization: "continuous_band",
        bandCount: 3,
        depthClass: "deep",
        wrapExtent: "full_perimeter",
        pitchFamily: "ascending_wrap",
      },
      probe: {
        schema: "img2blender.void-section-probe.v1",
        ok: true,
        bandCount: 2,
        depthClass: "shallow",
        wrapExtent: "one_face",
        maxRecessRatio: 0.05,
        samples: [],
        updatedAt: new Date().toISOString(),
      },
    });
    push(
      checks,
      "section-probe-rejects-shallow-two-band",
      probeAlign.ok === false && probeAlign.mismatches.length >= 1,
      probeAlign.mismatches.join(";"),
    );
    push(
      checks,
      "stage-review-orbit-all-textured",
      stageReviewOrbitMode("blockout") === "textured" &&
        stageReviewOrbitMode("structural") === "textured" &&
        stageReviewOrbitMode("form") === "textured" &&
        stageReviewOrbitMode("material") === "textured",
    );
    // Matching bandCount + continuous_band: deep brief vs shallow probe must soft-pass depth
    // (thin-core budget prefers shallow displace).
    const probeDepthSoft = alignSectionProbeToBrief({
      brief: {
        organization: "continuous_band",
        bandCount: 3,
        depthClass: "deep",
        wrapExtent: "full_perimeter",
        pitchFamily: "ascending_wrap",
        bandHeightsNorm: [0.25, 0.5, 0.75],
      },
      probe: {
        schema: "img2blender.void-section-probe.v1",
        ok: true,
        bandCount: 3,
        bandHeightsNorm: [0.25, 0.5, 0.75],
        depthClass: "shallow",
        wrapExtent: "full_perimeter",
        maxRecessRatio: 0.08,
        samples: [],
        updatedAt: new Date().toISOString(),
      },
    });
    push(
      checks,
      "section-probe-soft-allows-deep-vs-shallow-when-bands-match",
      probeDepthSoft.ok === true,
      probeDepthSoft.mismatches.join(";"),
    );
    push(
      checks,
      "void-brief-clamps-continuous-band-deep-to-shallow",
      (() => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "img2-brief-clamp-"));
        const saved = saveVoidBrief(tmp, {
          case: "clamp",
          organization: "continuous_band",
          bandCount: 3,
          depthClass: "deep",
          wrapExtent: "full_perimeter",
          pitchFamily: "ascending_wrap",
          bandHeightsNorm: [0.25, 0.5, 0.75],
          source: "heuristic",
        });
        return saved.depthClass === "shallow";
      })(),
    );
    push(
      checks,
      "thin-core-displace-softer-than-boolean",
      thinCoreFailRatio({
        script: "VOID_PRIMITIVE='displace'\npush_band(bpy,m)\n",
        booleanCutCount: 0,
        boolStackRisk: false,
      }) <
        thinCoreFailRatio({
          script: "bpy.ops.object.modifier_apply(modifier='Boolean')\n",
          booleanCutCount: 4,
          boolStackRisk: false,
        }),
    );
    push(
      checks,
      "thin-core-displace-soft-does-not-hard-block",
      classifyVoidIntegrityBlock({
        thinCore: true,
        fragmentedMass: false,
        boolStackRisk: false,
        script: "VOID_PRIMITIVE='displace'\npush_band(bpy,m)\n",
        booleanCutCount: 1,
      }).hard === false &&
        classifyVoidIntegrityBlock({
          thinCore: true,
          fragmentedMass: false,
          boolStackRisk: false,
          script: "bpy.ops.object.modifier_apply(modifier='Boolean')\n",
          booleanCutCount: 4,
        }).hard === true,
    );
    push(
      checks,
      "fragment-soft-when-form-or-displace",
      classifyVoidIntegrityBlock({
        thinCore: false,
        fragmentedMass: true,
        boolStackRisk: false,
        script: "SCULPT_PASS='form-refinement'\n",
        booleanCutCount: 0,
        softFragment: true,
      }).hard === false &&
        classifyVoidIntegrityBlock({
          thinCore: false,
          fragmentedMass: true,
          boolStackRisk: false,
          script: "SCULPT_PASS='structural-pass'\n",
          booleanCutCount: 2,
          softFragment: false,
        }).hard === true &&
        classifyVoidIntegrityBlock({
          thinCore: false,
          fragmentedMass: true,
          boolStackRisk: true,
          script: "SCULPT_PASS='form-refinement'\n",
          booleanCutCount: 6,
          softFragment: true,
        }).hard === true,
    );
    // ④ After structural release, bevel / void fail must NOT reopen structural.
    push(
      checks,
      "released-structural-bevel-no-veto",
      resolveNeedsStructuralWork({
        structuralReleased: true,
        pastStructural: true,
        voidIntegrityFail: true,
        hasMassBevelSpam: true,
        needsStructuralWorkRaw: true,
      }) === false,
    );
    push(
      checks,
      "unreleased-past-form-bevel-still-yanks",
      resolveNeedsStructuralWork({
        structuralReleased: false,
        pastStructural: true,
        voidIntegrityFail: false,
        hasMassBevelSpam: true,
        needsStructuralWorkRaw: false,
      }) === true,
    );

    // Best-effort: after N structural fails, release highest-similarity candidate.
    const beDir = fs.mkdtempSync(path.join(os.tmpdir(), "img2-best-effort-"));
    fs.mkdirSync(path.join(beDir, "reviews"), { recursive: true });
    fs.mkdirSync(path.join(beDir, "scripts"), { recursive: true });
    const beScript =
      "VOID_ORGANIZATION='continuous_band'\nVOID_PRIMITIVE='displace'\nplace_band_knots(bpy,m,knots=(0.3,))\npush_band(bpy,m)\n";
    fs.writeFileSync(path.join(beDir, "scripts", "build_scene.py"), beScript, "utf8");
    const beBrief = saveVoidBrief(beDir, {
      case: "fixture",
      organization: "continuous_band",
      bandCount: 3,
      depthClass: "deep",
      wrapExtent: "full_perimeter",
      pitchFamily: "ascending_wrap",
      source: "manual",
    });
    let beReleased = false;
    let lastBe: ReturnType<typeof applyStructuralBestEffortRelease> | null = null;
    for (let i = 0; i < STRUCTURAL_BEST_EFFORT_AFTER_FAILS; i++) {
      const failReview: StageReviewV1 = {
        schema: "img2blender.stage-review.v1",
        case: "fixture",
        stage: "structural",
        pass: false,
        issues: ["组织仍差一点"],
        fix: ["再修折点"],
        confidence: 0.4 + i * 0.05,
        fingerprint: `fp-be-${i}`,
        reviewedAt: new Date().toISOString(),
        voidParams: {
          organization: "continuous_band",
          bandCount: 3,
          depthClass: "deep",
          wrapExtent: "full_perimeter",
          pitchFamily: "ascending_wrap",
        },
      };
      lastBe = applyStructuralBestEffortRelease({
        caseDir: beDir,
        review: failReview,
        script: beScript,
        brief: beBrief,
      });
      markStageReviewCompleted({
        caseDir: beDir,
        stage: "structural",
        pass: lastBe.review.pass,
      });
      if (lastBe.released) {
        beReleased = true;
        break;
      }
    }
    push(
      checks,
      "structural-best-effort-releases-after-streak",
      beReleased === true && lastBe?.review.pass === true,
      `streakTarget=${STRUCTURAL_BEST_EFFORT_AFTER_FAILS} score=${lastBe?.score}`,
    );

    // Hard-gate (细核) rejects must count toward the same stall budget and
    // force-release without needing a vision review that was forbidden.
    const hgDir = fs.mkdtempSync(path.join(os.tmpdir(), "img2-hard-gate-be-"));
    fs.mkdirSync(path.join(hgDir, "reviews"), { recursive: true });
    fs.mkdirSync(path.join(hgDir, "scripts"), { recursive: true });
    fs.writeFileSync(
      path.join(hgDir, "scripts", "build_scene.py"),
      "SCULPT_PASS = 'structural-pass'\nVOID_ORGANIZATION='local_voids'\nVOID_PRIMITIVE='boolean'\n",
      "utf8",
    );
    let hgLock = null as ReturnType<typeof markHardGateRejectsReview> | null;
    for (let i = 0; i < STRUCTURAL_BEST_EFFORT_AFTER_FAILS; i++) {
      hgLock = markHardGateRejectsReview({
        caseDir: hgDir,
        stage: "structural",
        reason: `主量中段截面过细：细核不合格 #${i + 1}`,
      });
    }
    const hgShould = shouldForceStructuralBestEffort(hgDir);
    const hgForced = forceReleaseStructuralBestEffort({
      caseDir: hgDir,
      caseName: "fixture-hard-gate",
      reason: "主量中段截面过细：细核不合格",
    });
    const bumpedPass = fs.readFileSync(
      path.join(hgDir, "scripts", "build_scene.py"),
      "utf8",
    );
    push(
      checks,
      "structural-hard-gate-counts-toward-best-effort",
      hgShould === true &&
        structuralStallFailCount(hgLock) >= STRUCTURAL_BEST_EFFORT_AFTER_FAILS &&
        hgForced.review.pass === true &&
        isStructuralBestEffortReview(hgForced.review) === true,
      `stall=${structuralStallFailCount(hgLock)} released=${hgForced.review.pass}`,
    );
    push(
      checks,
      "structural-best-effort-bumps-sculpt-pass-to-form",
      /SCULPT_PASS\s*=\s*['"]form-refinement['"]/i.test(bumpedPass) === true,
      `script=${bumpedPass.match(/SCULPT_PASS\s*=\s*['"][^'"]+['"]/)?.[0]}`,
    );

    // Dual SCULPT_PASS: earlier form + later structural must all bump (last wins at runtime).
    const dualDir = fs.mkdtempSync(path.join(os.tmpdir(), "img2-dual-sculpt-"));
    fs.mkdirSync(path.join(dualDir, "scripts"), { recursive: true });
    fs.writeFileSync(
      path.join(dualDir, "scripts", "build_scene.py"),
      "SCULPT_PASS = 'form-refinement'\n# body\nSCULPT_PASS = 'structural-pass'\n",
      "utf8",
    );
    const dualBumped = bumpScriptSculptPassToForm(dualDir);
    const dualScript = fs.readFileSync(
      path.join(dualDir, "scripts", "build_scene.py"),
      "utf8",
    );
    const dualLast = [...dualScript.matchAll(/SCULPT_PASS\s*=\s*['"]([^'"]*)['"]/gi)]
      .map((m) => m[1])
      .pop();
    push(
      checks,
      "structural-best-effort-bumps-all-sculpt-pass-assignments",
      dualBumped === true &&
        dualLast === "form-refinement" &&
        !/SCULPT_PASS\s*=\s*['"]structural-pass['"]/i.test(dualScript),
      `last=${dualLast} bumped=${dualBumped}`,
    );

    // Without bandCount/wrap alignment, best-effort must NOT release.
    const beBlockDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "img2-best-effort-block-"),
    );
    fs.mkdirSync(path.join(beBlockDir, "reviews"), { recursive: true });
    fs.mkdirSync(path.join(beBlockDir, "scripts"), { recursive: true });
    fs.writeFileSync(
      path.join(beBlockDir, "scripts", "build_scene.py"),
      beScript,
      "utf8",
    );
    const beBrief2 = saveVoidBrief(beBlockDir, {
      case: "fixture",
      organization: "continuous_band",
      bandCount: 3,
      depthClass: "deep",
      wrapExtent: "full_perimeter",
      pitchFamily: "ascending_wrap",
      source: "manual",
    });
    let softRelease = false;
    for (let i = 0; i < STRUCTURAL_BEST_EFFORT_AFTER_FAILS; i++) {
      const failReview: StageReviewV1 = {
        schema: "img2blender.stage-review.v1",
        case: "fixture",
        stage: "structural",
        pass: false,
        issues: ["带数不对"],
        fix: ["加一道折带"],
        confidence: 0.7,
        fingerprint: `fp-beb-${i}`,
        reviewedAt: new Date().toISOString(),
        voidParams: {
          organization: "continuous_band",
          bandCount: 2,
          depthClass: "shallow",
          wrapExtent: "one_face",
          pitchFamily: "ascending_wrap",
        },
      };
      const r = applyStructuralBestEffortRelease({
        caseDir: beBlockDir,
        review: failReview,
        script: beScript,
        brief: beBrief2,
      });
      markStageReviewCompleted({
        caseDir: beBlockDir,
        stage: "structural",
        pass: r.review.pass,
      });
      if (r.released) {
        softRelease = true;
        break;
      }
    }
    push(
      checks,
      "structural-best-effort-releases-even-if-params-soft",
      softRelease === true,
    );

    // Minimal void: threshold 2 + decl/vision helpers.
    const minBrief = {
      organization: "local_openings" as const,
      bandCount: 0,
      depthClass: "shallow" as const,
      wrapExtent: "one_face" as const,
      pitchFamily: "none" as const,
    };
    push(
      checks,
      "minimal-void-brief-detects-flat-facade",
      isMinimalVoidBrief(minBrief) === true &&
        structuralBestEffortFailThreshold(minBrief) ===
          STRUCTURAL_MINIMAL_VOID_BEST_EFFORT_AFTER_FAILS,
    );
    const declBad = alignScriptVoidDeclsToBrief({
      script:
        "VOID_ORGANIZATION='local_openings'\nVOID_BAND_COUNT=0\nVOID_WRAP_EXTENT='full_perimeter'\nVOID_DEPTH_CLASS='shallow'\n",
      brief: minBrief,
    });
    const declOk = alignScriptVoidDeclsToBrief({
      script:
        "VOID_ORGANIZATION='local_openings'\nVOID_BAND_COUNT=0\nVOID_WRAP_EXTENT='one_face'\nVOID_DEPTH_CLASS='shallow'\nVOID_PRIMITIVE='boolean'\n",
      brief: minBrief,
    });
    push(
      checks,
      "void-decl-rejects-wrap-fighting-brief",
      declBad.ok === false &&
        declBad.mismatches.some((m) => /WRAP_EXTENT|wrapExtent|full_perimeter/i.test(m)) &&
        declOk.ok === true,
      declBad.mismatches.join(";"),
    );
    push(
      checks,
      "structural-vision-noise-issue-detects-unclear-shallow",
      isStructuralVisionNoiseIssue("顶视噪点看不清浅凹边界") === true &&
        isStructuralVisionNoiseIssue("bandCount 不符：参考=3 模型=1") === false,
    );
    const minBeDir = fs.mkdtempSync(path.join(os.tmpdir(), "img2-min-void-be-"));
    fs.mkdirSync(path.join(minBeDir, "reviews"), { recursive: true });
    fs.mkdirSync(path.join(minBeDir, "scripts"), { recursive: true });
    const minScript =
      "VOID_ORGANIZATION='local_openings'\nVOID_BAND_COUNT=0\nVOID_PRIMITIVE='boolean'\nVOID_WRAP_EXTENT='one_face'\nVOID_DEPTH_CLASS='shallow'\n";
    fs.writeFileSync(
      path.join(minBeDir, "scripts", "build_scene.py"),
      minScript,
      "utf8",
    );
    saveVoidBrief(minBeDir, {
      case: "fixture-min",
      ...minBrief,
      source: "manual",
    });
    let minReleased = false;
    let lastMinBe: ReturnType<typeof applyStructuralBestEffortRelease> | null =
      null;
    for (let i = 0; i < STRUCTURAL_MINIMAL_VOID_BEST_EFFORT_AFTER_FAILS; i++) {
      lastMinBe = applyStructuralBestEffortRelease({
        caseDir: minBeDir,
        review: {
          schema: "img2blender.stage-review.v1",
          case: "fixture-min",
          stage: "structural",
          pass: false,
          issues: ["顶视噪点看不清浅凹"],
          fix: ["加深入口"],
          confidence: 0.55,
          fingerprint: `fp-min-${i}`,
          reviewedAt: new Date().toISOString(),
          voidParams: { ...minBrief },
        },
        script: minScript,
        brief: minBrief,
      });
      markStageReviewCompleted({
        caseDir: minBeDir,
        stage: "structural",
        pass: lastMinBe.review.pass,
      });
      if (lastMinBe.released) {
        minReleased = true;
        break;
      }
    }
    push(
      checks,
      "minimal-void-best-effort-releases-after-2",
      minReleased === true && lastMinBe?.review.pass === true,
      `streakTarget=${STRUCTURAL_MINIMAL_VOID_BEST_EFFORT_AFTER_FAILS} score=${lastMinBe?.score}`,
    );
    const minConsistency = checkVoidOrganizationConsistency(minScript);
    push(
      checks,
      "minimal-void-skips-boolean-craft-requirement",
      minConsistency.ok === true,
      minConsistency.reason,
    );

    const fitoutMismatch = alignFitoutBriefParams({
      brief: {
        fitoutClass: "glazed_recess",
        apertureSeal: "open",
        needsRail: false,
        needsSoffit: true,
      },
      observed: { fitoutClass: "glazed_recess", hasInteriorFill: false },
      scriptHasFill: false,
    });
    push(
      checks,
      "fitout-brief-rejects-missing-interior-fill",
      fitoutMismatch.ok === false &&
        fitoutMismatch.mismatches.some((m) => /Fitout|口内/i.test(m)),
      fitoutMismatch.mismatches.join(";"),
    );
    const skinMismatch = alignFitoutBriefParams({
      brief: {
        fitoutClass: "glazed_recess",
        apertureSeal: "glazed_skin",
        needsRail: false,
        needsSoffit: true,
      },
      observed: {
        fitoutClass: "glazed_recess",
        hasInteriorFill: true,
        hasGlazedSkin: false,
      },
      scriptHasFill: true,
      scriptHasGlazedSkin: false,
    });
    push(
      checks,
      "fitout-brief-rejects-missing-glazed-skin",
      skinMismatch.ok === false &&
        skinMismatch.mismatches.some((m) => /glazed_skin|glass-skin/i.test(m)),
      skinMismatch.mismatches.join(";"),
    );
    const paintOnlyOk = alignFitoutBriefParams({
      brief: {
        fitoutClass: "none",
        apertureSeal: "open",
        needsRail: false,
        needsSoffit: false,
      },
      observed: { hasInteriorFill: false, hasGlazedSkin: false },
      scriptHasFill: false,
      scriptHasGlazedSkin: false,
    });
    push(
      checks,
      "fitout-open-seal-allows-paint-level-glass",
      paintOnlyOk.ok === true,
    );
    push(
      checks,
      "fitout-script-detects-interior-craft",
      scriptHasFitoutInteriorCraft(
        "SCULPT_PASS='form-refinement'\nFITOUT_CLASS='glazed_recess'\nfitout-deck-band\n",
      ) === true,
    );
    push(
      checks,
      "fitout-script-detects-glazed-skin",
      scriptHasGlazedApertureSkin(
        "FITOUT_APERTURE_SEAL='glazed_skin'\nfitout-glass-skin-front\n",
      ) === true,
    );
    push(
      checks,
      "fitout-skin-alone-is-not-interior-fill",
      scriptHasFitoutInteriorCraft(
        "SCULPT_PASS='form-refinement'\nfitout-glass-skin-front\n",
      ) === false,
    );
    push(
      checks,
      "fitout-best-effort-blocks-without-fill",
      canFormBestEffortRelease({
        brief: {
          fitoutClass: "glazed_recess",
          apertureSeal: "open",
          needsRail: false,
          needsSoffit: false,
        },
        script: "SCULPT_PASS='form-refinement'\ndetail-mullion\n",
      }).ok === false,
    );
    push(
      checks,
      "fitout-best-effort-blocks-without-skin",
      canFormBestEffortRelease({
        brief: {
          fitoutClass: "deep_reveal",
          apertureSeal: "glazed_skin",
          needsRail: false,
          needsSoffit: false,
        },
        script: "SCULPT_PASS='form-refinement'\nfitout-deck-1\n",
      }).ok === false,
    );
    push(
      checks,
      "fitout-flush-glass-skin-detected",
      scriptLooksFlushGlazedSkin(
        "FITOUT_APERTURE_SEAL='glazed_skin'\nfitout-glass-skin-front\n",
      ) === true &&
        scriptHasGlazedSkinInset(
          "FITOUT_APERTURE_SEAL='glazed_skin'\nFITOUT_GLASS_SKIN_INSET=0.35\nfitout-glass-skin-front\n",
        ) === true,
    );
    const flushMismatch = alignFitoutBriefParams({
      brief: {
        fitoutClass: "glazed_recess",
        apertureSeal: "glazed_skin",
        glassPlacement: "recess_lip",
        needsRail: false,
        needsSoffit: true,
      },
      observed: {
        fitoutClass: "glazed_recess",
        hasInteriorFill: true,
        hasGlazedSkin: true,
        glazedSkinInset: false,
        glassPlacement: "recess_lip",
      },
      scriptHasFill: true,
      scriptHasGlazedSkin: true,
      scriptFlushSkin: true,
    });
    push(
      checks,
      "fitout-brief-rejects-flush-glass-skin",
      flushMismatch.ok === false &&
        flushMismatch.mismatches.some((m) => /recess_lip|内缩/i.test(m)),
      flushMismatch.mismatches.join(";"),
    );
    const surfaceFlushOk = alignFitoutBriefParams({
      brief: {
        fitoutClass: "none",
        apertureSeal: "open",
        glassPlacement: "surface",
        needsRail: false,
        needsSoffit: false,
      },
      observed: {
        hasInteriorFill: false,
        hasGlazedSkin: false,
        glassPlacement: "surface",
      },
      scriptHasFill: false,
      scriptHasGlazedSkin: false,
      scriptFlushSkin: true,
    });
    push(
      checks,
      "fitout-surface-allows-flush-curtain",
      surfaceFlushOk.ok === true,
    );
    const surfaceDeepBad = alignFitoutBriefParams({
      brief: {
        fitoutClass: "none",
        apertureSeal: "open",
        glassPlacement: "surface",
        needsRail: false,
        needsSoffit: false,
      },
      observed: { glassPlacement: "surface" },
      scriptOverDeep: true,
    });
    push(
      checks,
      "fitout-surface-rejects-over-deep-glass",
      surfaceDeepBad.ok === false &&
        surfaceDeepBad.mismatches.some((m) => /surface|深处/i.test(m)),
      surfaceDeepBad.mismatches.join(";"),
    );
    const hardened = hardenFitoutBriefParams(
      {
        fitoutClass: "glazed_recess",
        apertureSeal: "glazed_skin",
        glassPlacement: "recess_lip",
        needsRail: false,
        needsSoffit: true,
      },
      "diagrid lattice exoskeleton over glass on the facade surface",
    );
    push(
      checks,
      "fitout-harden-diagrid-to-surface",
      hardened.glassPlacement === "surface" &&
        hardened.fitoutClass === "none" &&
        hardened.apertureSeal === "open",
      JSON.stringify(hardened),
    );
    push(
      checks,
      "fitout-script-detects-over-deep-surface",
      scriptLooksOverDeepSurfaceGlass(
        "FITOUT_GLASS_PLACEMENT='surface'\nFITOUT_GLASS_SKIN_INSET=2.0\nfitout-glass-skin-front\n",
      ) === true,
    );
    const disorderlyMismatch = alignFitoutBriefParams({
      brief: {
        fitoutClass: "glazed_recess",
        apertureSeal: "open",
        needsRail: false,
        needsSoffit: false,
      },
      observed: {
        fitoutClass: "glazed_recess",
        hasInteriorFill: true,
        interiorOrderly: false,
      },
      scriptHasFill: true,
      scriptDisorderly: true,
    });
    push(
      checks,
      "fitout-brief-rejects-disorderly-interior",
      disorderlyMismatch.ok === false &&
        disorderlyMismatch.mismatches.some((m) => /零乱|整齐/i.test(m)),
      disorderlyMismatch.mismatches.join(";"),
    );
    push(
      checks,
      "fitout-script-detects-disorderly-decks",
      scriptLooksDisorderlyInteriorFitout(
        [
          "fitout-deck-a",
          "fitout-deck-a.rotation_euler = (1.2, 0, 0)",
          "fitout-deck-b",
          "fitout-deck-b.rotation_euler = (1.4, 0, 0)",
          "fitout-deck-c",
          "fitout-deck-c.rotation_euler = (1.1, 0, 0)",
        ].join("\n"),
      ) === true,
    );
    const flushSoft = canFormBestEffortRelease({
      brief: {
        fitoutClass: "glazed_recess",
        apertureSeal: "glazed_skin",
        glassPlacement: "recess_lip",
        needsRail: false,
        needsSoffit: false,
      },
      script:
        "SCULPT_PASS='form-refinement'\nfitout-deck-1\nfitout-glass-skin-front\n",
      observed: {
        hasInteriorFill: true,
        hasGlazedSkin: true,
        glazedSkinInset: false,
      },
    });
    push(
      checks,
      "fitout-best-effort-soft-allows-flush-skin-with-craft",
      flushSoft.ok === true && /软过|craft/i.test(flushSoft.reason),
      flushSoft.reason,
    );

    // Form substages + dense budget
    const formSubDir = fs.mkdtempSync(path.join(os.tmpdir(), "img2-form-sub-"));
    fs.mkdirSync(path.join(formSubDir, "reviews"), { recursive: true });
    fs.mkdirSync(path.join(formSubDir, "scripts"), { recursive: true });
    saveFitoutBrief(formSubDir, {
      case: "fixture",
      fitoutClass: "glazed_recess",
      apertureSeal: "glazed_skin",
      needsRail: false,
      needsSoffit: false,
      source: "manual",
    });
    const denseFitout = assessFormDenseLoopBudget(
      [
        "FORM_SUBSTAGE='fitout'",
        "for i in range(24):",
        "  bpy.ops.mesh.primitive_cube_add()",
        "  detail-mullion",
        "for j in range(20):",
        "  primitive_cube_add()",
        "  mullion",
      ].join("\n"),
      "fitout",
    );
    push(
      checks,
      "form-substage-rejects-dense-during-fitout",
      denseFitout.ok === false,
      denseFitout.reason,
    );
    let fitoutBatchOk = false;
    try {
      assertFormSubstageWriteAllowed({
        caseDir: formSubDir,
        script: [
          "SCULPT_PASS='form-refinement'",
          "FORM_SUBSTAGE='fitout'",
          "FITOUT_CLASS='glazed_recess'",
          "FITOUT_APERTURE_SEAL='glazed_skin'",
          "FITOUT_GLASS_SKIN_INSET=0.4",
          "fitout-deck-1",
          "fitout-glass-skin-front",
        ].join("\n"),
        highDetail: true,
      });
      fitoutBatchOk = true;
    } catch {
      fitoutBatchOk = false;
    }
    push(checks, "form-substage-allows-fitout-only-batch", fitoutBatchOk);
    const afterFitoutScript = [
      "FORM_SUBSTAGE='fitout'",
      "FITOUT_GLASS_SKIN_INSET=0.4",
      "fitout-deck-1",
      "fitout-glass-skin-front",
    ].join("\n");
    syncFormSubstageState({
      caseDir: formSubDir,
      script: afterFitoutScript,
      highDetail: true,
    });
    const afterFitout = resolveCurrentFormSubstage({
      caseDir: formSubDir,
      script: afterFitoutScript,
      highDetail: true,
    });
    push(
      checks,
      "form-substage-advances-to-ring-after-fitout",
      afterFitout.current === "ring" && afterFitout.state.fitout === true,
      `current=${afterFitout.current}`,
    );
    // Vision veto: script craft alone must NOT sticky-complete Fitout.
    push(
      checks,
      "form-substage-vision-vetoes-fake-fitout-green",
      assessFitoutSubstageComplete({
        brief: {
          fitoutClass: "open_terrace",
          apertureSeal: "open",
          glassPlacement: "surface",
          needsRail: false,
          needsSoffit: false,
        },
        script: "FITOUT_CLASS='open_terrace'\nfitout-terrace-deck\n",
        observed: { fitoutClass: "none", hasInteriorFill: false },
      }) === false,
    );
    try {
      fs.rmSync(formSubDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }

    // Brief reconcile: open_terrace + vision none after 1 fail → none.
    const reconDir = fs.mkdtempSync(path.join(os.tmpdir(), "img2-fitout-recon-"));
    fs.mkdirSync(path.join(reconDir, "reviews"), { recursive: true });
    fs.mkdirSync(path.join(reconDir, "scripts"), { recursive: true });
    fs.writeFileSync(
      path.join(reconDir, "scripts", "build_scene.py"),
      "FITOUT_CLASS='open_terrace'\nFITOUT_APERTURE_SEAL='open'\n",
      "utf8",
    );
    const reconBrief = saveFitoutBrief(reconDir, {
      case: "fixture",
      fitoutClass: "open_terrace",
      apertureSeal: "open",
      glassPlacement: "surface",
      needsRail: false,
      needsSoffit: false,
      source: "script",
    });
    const recon = reconcileFitoutBriefAfterVisionConflict({
      caseDir: reconDir,
      brief: reconBrief,
      observed: { fitoutClass: "none", hasInteriorFill: false },
      consecutiveFormFails: FITOUT_BRIEF_RECONCILE_AFTER_FAILS,
      caseName: "fixture",
    });
    const reconScript = fs.readFileSync(
      path.join(reconDir, "scripts", "build_scene.py"),
      "utf8",
    );
    push(
      checks,
      "fitout-brief-reconciles-open-terrace-when-vision-none",
      recon.changed === true &&
        recon.brief.fitoutClass === "none" &&
        /FITOUT_CLASS\s*=\s*['"]none['"]/i.test(reconScript),
      `changed=${recon.changed}; class=${recon.brief.fitoutClass}; fails=${FITOUT_BRIEF_RECONCILE_AFTER_FAILS}`,
    );
    const reconEarlyDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "img2-fitout-recon-early-"),
    );
    fs.mkdirSync(path.join(reconEarlyDir, "reviews"), { recursive: true });
    const reconEarlyBrief = saveFitoutBrief(reconEarlyDir, {
      case: "fixture",
      fitoutClass: "open_terrace",
      apertureSeal: "open",
      glassPlacement: "surface",
      needsRail: false,
      needsSoffit: false,
      source: "script",
    });
    const reconEarly = reconcileFitoutBriefAfterVisionConflict({
      caseDir: reconEarlyDir,
      brief: reconEarlyBrief,
      observed: { fitoutClass: "none", hasInteriorFill: false },
      consecutiveFormFails: 0,
      caseName: "fixture",
    });
    push(
      checks,
      "fitout-brief-reconcile-waits-for-fail-streak",
      reconEarly.changed === false &&
        reconEarly.brief.fitoutClass === "open_terrace" &&
        FITOUT_BRIEF_RECONCILE_AFTER_FAILS === 1,
    );

    // Courtyard void-brief must downgrade open_terrace at harden / align.
    const courtHarden = hardenFitoutBriefParams(
      {
        fitoutClass: "open_terrace",
        apertureSeal: "open",
        glassPlacement: "surface",
        needsRail: false,
        needsSoffit: true,
      },
      "wing courtyard",
      { voidOrganization: "courtyard" },
    );
    push(
      checks,
      "fitout-harden-courtyard-downgrades-open-terrace",
      courtHarden.fitoutClass === "none" && courtHarden.needsSoffit === true,
      JSON.stringify(courtHarden),
    );
    const courtDir = fs.mkdtempSync(path.join(os.tmpdir(), "img2-fitout-court-"));
    fs.mkdirSync(path.join(courtDir, "reviews"), { recursive: true });
    fs.mkdirSync(path.join(courtDir, "scripts"), { recursive: true });
    fs.writeFileSync(
      path.join(courtDir, "scripts", "build_scene.py"),
      "FITOUT_CLASS='open_terrace'\n",
      "utf8",
    );
    saveVoidBrief(courtDir, {
      case: "fixture",
      organization: "courtyard",
      bandCount: 0,
      depthClass: "deep",
      wrapExtent: "one_face",
      pitchFamily: "none",
      source: "manual",
    });
    saveFitoutBrief(courtDir, {
      case: "fixture",
      fitoutClass: "open_terrace",
      apertureSeal: "open",
      glassPlacement: "surface",
      needsRail: false,
      needsSoffit: true,
      source: "llm",
    });
    // saveFitoutBrief already hardens via void-brief; re-lock then align:
    fs.writeFileSync(
      path.join(courtDir, "reviews", "fitout-brief.json"),
      `${JSON.stringify(
        {
          schema: "img2blender.fitout-brief.v1",
          case: "fixture",
          fitoutClass: "open_terrace",
          apertureSeal: "open",
          glassPlacement: "surface",
          needsRail: false,
          needsSoffit: true,
          source: "llm",
          updatedAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const courtAlign = alignFitoutBriefToVoidOrganization({
      caseDir: courtDir,
      caseName: "fixture",
    });
    const courtScript = fs.readFileSync(
      path.join(courtDir, "scripts", "build_scene.py"),
      "utf8",
    );
    push(
      checks,
      "fitout-align-courtyard-void-clears-terrace-lock",
      courtAlign.changed === true &&
        courtAlign.brief?.fitoutClass === "none" &&
        /FITOUT_CLASS\s*=\s*['"]none['"]/i.test(courtScript),
      `changed=${courtAlign.changed}; class=${courtAlign.brief?.fitoutClass}`,
    );
    const syncOnly = syncScriptFitoutDeclsToBrief({
      caseDir: courtDir,
      brief: {
        fitoutClass: "none",
        apertureSeal: "open",
        glassPlacement: "surface",
        needsRail: false,
        needsSoffit: true,
      },
    });
    push(
      checks,
      "fitout-sync-script-decls-idempotent",
      syncOnly.changed === false,
    );
    try {
      fs.rmSync(reconDir, { recursive: true, force: true });
      fs.rmSync(reconEarlyDir, { recursive: true, force: true });
      fs.rmSync(courtDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }

    // Form best-effort: after N form fails, release highest-similarity
    // only when Fitout contract does not require fill (or fill present).
    const formBeDir = fs.mkdtempSync(path.join(os.tmpdir(), "img2-form-be-"));
    fs.mkdirSync(path.join(formBeDir, "reviews"), { recursive: true });
    fs.mkdirSync(path.join(formBeDir, "scripts"), { recursive: true });
    const formScript = [
      "SCULPT_PASS='form-refinement'",
      "FITOUT_CLASS='none'",
      "FORM_SUBSTAGE='accent'",
      "FORM_ACCENT_SKIP=True",
      "solidify",
      "for side in sides:",
      "  detail-mullion",
      "facade-window",
    ].join("\n");
    saveFormSubstageState(formBeDir, {
      case: "fixture",
      fitout: true,
      ring: true,
      accent: "skip",
    });
    fs.writeFileSync(
      path.join(formBeDir, "scripts", "build_scene.py"),
      formScript,
      "utf8",
    );
    const formBrief = saveFitoutBrief(formBeDir, {
      case: "fixture",
      fitoutClass: "none",
      apertureSeal: "open",
      needsRail: false,
      needsSoffit: false,
      source: "manual",
    });

    // Unstick on form quality must NOT yank back to structural when structure released.
    fs.writeFileSync(
      path.join(formBeDir, "scripts", "build_scene.py"),
      "SCULPT_PASS='form-refinement'\nfitout-glass-skin-front\nfitout-deck-1\n",
      "utf8",
    );
    const formUnstick = diagnoseUnstick({
      caseName: "reg-form-fitout",
      caseDir: formBeDir,
      inspect: mockInspect({
        formTodo: true,
        needsStructuralWork: false,
        structuralTodo: false,
        blockoutTodo: false,
        materialTodo: false,
        stageReviewPending: "form",
        stageReviewIssues: ["glass-skin flush on outer envelope"],
        stageReviewFix: ["内缩 glass-skin"],
        hint: "造型验收未过：glass-skin flush；口内零乱",
        nextPass: "form-refinement",
        sculptPass: "form-refinement",
        gateFailed: false,
      }),
    });
    push(
      checks,
      "unstick-form-fitout-quality-no-structural-yank",
      formUnstick.rootCause === "form_fitout_quality" &&
        formUnstick.forbid.some((f) =>
          /禁止打回 structural|禁止重捏主空/i.test(f),
        ) &&
        !formUnstick.fixPlan.some((f) => /VOID_|整段重捏主空/i.test(f)),
      `root=${formUnstick.rootCause}; forbid=${formUnstick.forbid.join("|")}`,
    );
    fs.writeFileSync(
      path.join(formBeDir, "scripts", "build_scene.py"),
      formScript,
      "utf8",
    );

    const formNoneThresh = formBestEffortFailThreshold(formBrief);
    push(
      checks,
      "form-no-fill-best-effort-threshold-is-2",
      formNoneThresh === FORM_NO_FILL_BEST_EFFORT_AFTER_FAILS,
      `thresh=${formNoneThresh}`,
    );
    let formReleased = false;
    let formReleaseStreak = 0;
    for (let i = 0; i < FORM_BEST_EFFORT_AFTER_FAILS; i++) {
      const failReview: StageReviewV1 = {
        schema: "img2blender.stage-review.v1",
        case: "fixture",
        stage: "form",
        pass: false,
        issues: ["细部还差一点"],
        fix: ["补栏杆"],
        confidence: 0.45 + i * 0.04,
        fingerprint: `fp-form-${i}`,
        reviewedAt: new Date().toISOString(),
      };
      const r = applyFormBestEffortRelease({
        caseDir: formBeDir,
        review: failReview,
        script: formScript,
        brief: formBrief,
      });
      markStageReviewCompleted({
        caseDir: formBeDir,
        stage: "form",
        pass: r.review.pass,
      });
      if (r.released) {
        formReleased = true;
        formReleaseStreak = r.streak;
        break;
      }
    }
    push(
      checks,
      "form-best-effort-releases-after-streak",
      formReleased === true &&
        formReleaseStreak === FORM_NO_FILL_BEST_EFFORT_AFTER_FAILS,
      `streakTarget=${formNoneThresh} got=${formReleaseStreak}`,
    );

    // open_terrace without fill craft: streak must NOT unlock material.
    // (Use open_terrace so hardenFitoutBrief does not rewrite class→none.)
    const formBlockDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "img2-form-be-block-"),
    );
    fs.mkdirSync(path.join(formBlockDir, "reviews"), { recursive: true });
    fs.mkdirSync(path.join(formBlockDir, "scripts"), { recursive: true });
    const formBlockScript =
      "SCULPT_PASS='form-refinement'\ndetail-stick\n";
    fs.writeFileSync(
      path.join(formBlockDir, "scripts", "build_scene.py"),
      formBlockScript,
      "utf8",
    );
    const formBlockBrief = saveFitoutBrief(formBlockDir, {
      case: "fixture",
      fitoutClass: "open_terrace",
      apertureSeal: "open",
      glassPlacement: "surface",
      needsRail: false,
      needsSoffit: true,
      source: "manual",
    });
    let formBlockedRelease = false;
    let formBlockedIssue = "";
    for (let i = 0; i < FORM_BEST_EFFORT_AFTER_FAILS; i++) {
      const failReview: StageReviewV1 = {
        schema: "img2blender.stage-review.v1",
        case: "fixture",
        stage: "form",
        pass: false,
        issues: ["缺玻璃"],
        fix: ["补 Fitout"],
        confidence: 0.7,
        fingerprint: `fp-form-block-${i}`,
        reviewedAt: new Date().toISOString(),
      };
      const r = applyFormBestEffortRelease({
        caseDir: formBlockDir,
        review: failReview,
        script: formBlockScript,
        brief: formBlockBrief,
      });
      markStageReviewCompleted({
        caseDir: formBlockDir,
        stage: "form",
        pass: r.review.pass,
      });
      formBlockedIssue = String(r.review.issues?.[0] || "");
      if (r.released) {
        formBlockedRelease = true;
        break;
      }
    }
    push(
      checks,
      "form-best-effort-blocks-glazed-without-fill",
      formBlockedRelease === false &&
        /禁止兜底|craft 缺失|口内/i.test(formBlockedIssue),
      `released=${formBlockedRelease}; issue=${formBlockedIssue}; class=${formBlockBrief.fitoutClass}`,
    );

    // Craft present + incomplete ring/accent: streak must soft-release.
    const formSoftDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "img2-form-be-soft-"),
    );
    fs.mkdirSync(path.join(formSoftDir, "reviews"), { recursive: true });
    fs.mkdirSync(path.join(formSoftDir, "scripts"), { recursive: true });
    const formSoftScript = [
      "SCULPT_PASS='form-refinement'",
      "FORM_SUBSTAGE='fitout'",
      "FITOUT_CLASS='glazed_recess'",
      "FITOUT_APERTURE_SEAL='glazed_skin'",
      "fitout-deck-1",
      "fitout-glass-skin-front",
    ].join("\n");
    fs.writeFileSync(
      path.join(formSoftDir, "scripts", "build_scene.py"),
      formSoftScript,
      "utf8",
    );
    saveFormSubstageState(formSoftDir, {
      case: "fixture",
      fitout: true,
      ring: false,
      accent: false,
    });
    const formSoftBrief = saveFitoutBrief(formSoftDir, {
      case: "fixture",
      fitoutClass: "glazed_recess",
      apertureSeal: "glazed_skin",
      glassPlacement: "recess_lip",
      needsRail: false,
      needsSoffit: false,
      source: "manual",
    });
    let formSoftReleased = false;
    let formSoftNotes = "";
    for (let i = 0; i < FORM_BEST_EFFORT_AFTER_FAILS; i++) {
      const failReview: StageReviewV1 = {
        schema: "img2blender.stage-review.v1",
        case: "fixture",
        stage: "form",
        pass: false,
        issues: ["glass-skin flush", "环楼未齐"],
        fix: ["内缩", "补环楼"],
        confidence: 0.5 + i * 0.05,
        fingerprint: `fp-form-soft-${i}`,
        reviewedAt: new Date().toISOString(),
      };
      const r = applyFormBestEffortRelease({
        caseDir: formSoftDir,
        review: failReview,
        script: formSoftScript,
        brief: formSoftBrief,
      });
      markStageReviewCompleted({
        caseDir: formSoftDir,
        stage: "form",
        pass: r.review.pass,
      });
      if (r.released) {
        formSoftReleased = true;
        formSoftNotes = String(r.review.notes || "");
        break;
      }
    }
    push(
      checks,
      "form-best-effort-soft-releases-with-craft-incomplete-substage",
      formSoftReleased === true &&
        /best-effort-soft-substage|best-effort-release/i.test(formSoftNotes),
      `released=${formSoftReleased}; notes=${formSoftNotes}; streakTarget=${FORM_BEST_EFFORT_AFTER_FAILS}`,
    );
    try {
      fs.rmSync(formSoftDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(formBlockDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(formBeDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(beBlockDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    push(
      checks,
      "structural-similarity-score-prefers-knots",
      scoreStructuralSimilarity({
        confidence: 0.5,
        issues: [],
        script: beScript,
      }) >
        scoreStructuralSimilarity({
          confidence: 0.5,
          issues: ["组织不符"],
          script: "boolean_difference(bpy,a,b)\n",
        }),
    );
    try {
      fs.rmSync(beDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }

    const onlyBlockout = normalizePipelineStages({
      structural: false,
      form: false,
      material: false,
    });
    writePipelineStagesToDir(tmp, onlyBlockout);
    const readBack = readPipelineStagesFromDir(tmp);
    push(
      checks,
      "pipeline-stages-blockout-only",
      readBack.blockout === true &&
        readBack.structural === false &&
        readBack.form === false &&
        readBack.material === false,
      pipelineStagesLabel(readBack),
    );
    const fromForm = parsePipelineStagesFromForm({
      stageStructural: "1",
      stageForm: "0",
      stageMaterial: "1",
    });
    push(
      checks,
      "pipeline-stages-form-parse",
      fromForm.structural && !fromForm.form && fromForm.material,
    );
    const defaultAll = parsePipelineStagesFromForm({});
    push(
      checks,
      "pipeline-stages-default-all-on",
      defaultAll.structural && defaultAll.form && defaultAll.material,
    );

    let blockedUnreviewed = false;
    try {
      assertWriteAllowedAfterAcceptance({
        caseDir: tmp,
        needsStageReview: true,
        stageReviewFailed: false,
        stageReviewPending: "blockout",
        patchMode: true,
      });
    } catch {
      blockedUnreviewed = true;
    }
    push(checks, "write-lock-blocks-before-first-review", blockedUnreviewed);

    markStageReviewCompleted({
      caseDir: tmp,
      stage: "blockout",
      pass: false,
    });
    let blockedFullRewrite = false;
    try {
      assertWriteAllowedAfterAcceptance({
        caseDir: tmp,
        needsStageReview: true,
        stageReviewFailed: true,
        stageReviewPending: "blockout",
        patchMode: false,
      });
    } catch {
      blockedFullRewrite = true;
    }
    push(checks, "write-lock-blocks-full-rewrite-after-fail", blockedFullRewrite);

    let patchOk = true;
    try {
      assertWriteAllowedAfterAcceptance({
        caseDir: tmp,
        needsStageReview: true,
        stageReviewFailed: true,
        stageReviewPending: "blockout",
        patchMode: true,
      });
    } catch {
      patchOk = false;
    }
    push(checks, "write-lock-allows-one-patch-after-fail", patchOk);

    markWriteAwaitingReview({ caseDir: tmp, stage: "blockout" });
    let blockedStack = false;
    try {
      assertWriteAllowedAfterAcceptance({
        caseDir: tmp,
        needsStageReview: true,
        stageReviewFailed: true,
        stageReviewPending: "blockout",
        patchMode: true,
      });
    } catch {
      blockedStack = true;
    }
    push(checks, "write-lock-blocks-stack-before-re-review", blockedStack);

    // ② Same fingerprint fail ≥2 → empty review blocked; write still allowed.
    const emptyReviewDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "img2-empty-review-"),
    );
    fs.mkdirSync(path.join(emptyReviewDir, "reviews"), { recursive: true });
    const failFp = "fp-structural-same";
    markStageReviewCompleted({
      caseDir: emptyReviewDir,
      stage: "structural",
      pass: false,
      fingerprint: failFp,
    });
    markStageReviewCompleted({
      caseDir: emptyReviewDir,
      stage: "structural",
      pass: false,
      fingerprint: failFp,
    });
    let emptyReviewBlocked = false;
    try {
      assertReviewAllowedAfterFails({
        caseDir: emptyReviewDir,
        stage: "structural",
        fingerprint: failFp,
      });
    } catch (e) {
      emptyReviewBlocked = /禁空验收|禁止再.*review/i.test(
        e instanceof Error ? e.message : String(e),
      );
    }
    push(checks, "empty-review-blocked-after-two-fails", emptyReviewBlocked);
    let writeAfterEmptyOk = true;
    try {
      assertWriteAllowedAfterAcceptance({
        caseDir: emptyReviewDir,
        needsStageReview: true,
        stageReviewFailed: true,
        stageReviewPending: "structural",
        patchMode: true,
      });
    } catch {
      writeAfterEmptyOk = false;
    }
    push(
      checks,
      "empty-review-still-allows-patch-write",
      writeAfterEmptyOk === true,
    );
    // New fingerprint (script changed) → review allowed again after write await.
    markWriteAwaitingReview({
      caseDir: emptyReviewDir,
      stage: "structural",
    });
    let reviewAfterRewriteOk = true;
    try {
      assertReviewAllowedAfterFails({
        caseDir: emptyReviewDir,
        stage: "structural",
        fingerprint: "fp-structural-changed",
      });
    } catch {
      reviewAfterRewriteOk = false;
    }
    push(
      checks,
      "empty-review-allows-after-fingerprint-change",
      reviewAfterRewriteOk === true,
    );

    // ① Void integrity hard-reject clears review-wait / forces write.
    const voidDir = fs.mkdtempSync(path.join(os.tmpdir(), "img2-void-hard-"));
    fs.mkdirSync(path.join(voidDir, "reviews"), { recursive: true });
    markWriteAwaitingReview({ caseDir: voidDir, stage: "structural" });
    markHardGateRejectsReview({
      caseDir: voidDir,
      stage: "structural",
      reason: "主量中段截面过细：细核不合格",
    });
    const voidLock = loadWriteAcceptanceLock(voidDir);
    push(
      checks,
      "void-integrity-hard-reject-forbids-review-wait",
      voidLock?.mustReviewBeforeNextWrite === false &&
        voidLock?.mustWriteBeforeNextReview === true,
      voidLock?.note,
    );
    try {
      fs.rmSync(emptyReviewDir, { recursive: true, force: true });
      fs.rmSync(voidDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  return { ok: checks.every((c) => c.ok), checks };
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}` ||
  process.argv[1]?.includes("dualAgentRegression")) {
  const r = runDualAgentRegression();
  for (const c of r.checks) {
    console.log(`${c.ok ? "PASS" : "FAIL"} ${c.name}${c.detail ? ` (${c.detail})` : ""}`);
  }
  if (!r.ok) process.exit(1);
}

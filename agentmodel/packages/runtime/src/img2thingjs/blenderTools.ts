/**
 * Blender-native tool surface for img2blender workflow.
 * Separate from ThingJS factory tools — agents must use these when
 * reviews/modeling-backend.json === "blender".
 */
import fs from "node:fs";
import path from "node:path";
import type { ToolDefinition } from "../tools/builtin";
import {
  assertUserId,
  beginCaseContinue,
  caseDir,
  ensureInsideRoot,
  getContinueBundle,
  workspaceCaseRel,
} from "./service";
import {
  afterBlenderScriptWrite,
  blenderPassAtLeast,
  ensureStageReviewOrbitRenders,
  inspectBlenderCase,
  writeBlenderPipelineStatus,
  isBlenderScriptPath,
  parseBlenderSculptPass,
  scriptUsesPrincipledBsdfByName,
  detectForeshorteningSteppedMassHeights,
  detectWeakSideOpenings,
  detectWeakSidePaint,
  detectSharedGlobalFacadeUv,
  detectChaoticFacadeUv,
  detectAnnexMaterialSkipped,
  detectBrokenMaterialHang,
  detectSparseSideFacadePaint,
  readModelingBackendFromDir,
  runBlenderCaseBuild,
  runBlenderPaintFacade,
} from "./blender";
import {
  assessHighDetailFormCraft,
  detectWeakDetailPaint,
  modelingDetailPolicy,
  readModelingDetailFromDir,
} from "./modelingDetail";
import {
  pipelineStagesLabel,
  readPipelineStagesFromDir,
} from "./pipelineStages";
import {
  deriveEquipmentPartsWithLlm,
  EQUIPMENT_PARTS_REL,
  isEquipmentCase,
  readEquipmentFamilyFromDir,
  readEquipmentPartsFromDir,
  writeEquipmentPartsToDir,
} from "./equipmentMode";
import { assessEquipmentScriptGate } from "./equipmentFamilies";
import {
  deriveStructuralPartsWithLlm,
  listEvidenceElevations,
  loadCaseEnvelopeSummary,
  loadCaseReferenceImages,
  saveStructuralParts,
  STRUCTURAL_PARTS_REL,
  validateStructuralPartsShape,
} from "./structuralParts";
import {
  computeStageFingerprint,
  isStageReviewValid,
  loadStageReview,
  runStageReviewWithLlm,
  saveStageReview,
  STAGE_REVIEW_REQUIRED,
  summarizeStageReview,
  type StageReviewId,
} from "./stageReview";
import {
  alreadyUnstuckSameFingerprint,
  computeUnstickFingerprint,
  diagnoseUnstick,
  loadUnstickDiagnosis,
  readBlenderCliStatus,
  summarizeUnstick,
} from "./unstick";
import {
  checkPythonSyntax,
  preserveLastGoodBeforeOverwrite,
} from "./scriptSyntax";
import {
  assessMassAssemblyGate,
  assessMassBriefGate,
  detectPrematureBlockoutDetail,
  MASS_BRIEF_REL,
} from "./massAssembly";
import {
  assertWriteAllowedAfterAcceptance,
  assertReviewAllowedAfterFails,
  loadWriteAcceptanceLock,
  markHardGateRejectsReview,
  markStageReviewCompleted,
  markWriteAwaitingReview,
  structuralStallFailCount,
} from "./writeAcceptance";
import {
  detectBooleanStackRisk,
  detectDisplaceMissingEdgeControls,
  detectPrematureStructuralFitout,
  scriptHasStructuralVoidCraft,
} from "./structuralVoid";
import {
  assertStructuralVoidStrategy,
  checkVoidOrganizationConsistency,
  escalateVoidStrategyAfterStructuralFail,
  loadVoidStrategy,
  VOID_STRATEGY_DECLARE_HINT,
} from "./voidStrategy";
import {
  forceReleaseStructuralBestEffort,
  isStructuralBestEffortReview,
  loadStructuralBestCandidate,
  saveStructuralBestCandidate,
  scoreStructuralSimilarity,
  shouldForceStructuralBestEffort,
  structuralBestEffortFailThreshold,
} from "./structuralBestEffort";
import {
  alignScriptVoidDeclsToBrief,
  deriveVoidBriefWithLlm,
  isMinimalVoidBrief,
  loadVoidBrief,
  VOID_BRIEF_REL,
} from "./voidBrief";
import {
  apertureSealRequiresGlazedSkin,
  defaultGlassPlacement,
  deriveFitoutBriefWithLlm,
  detectFacadeMappedOntoGlassSkin,
  FITOUT_BRIEF_REL,
  fitoutClassRequiresFill,
  glassPlacementRequiresInset,
  loadFitoutBrief,
  scriptHasFitoutInteriorCraft,
  scriptHasGlazedApertureSkin,
  scriptHasGlazedSkinInset,
  scriptLooksDisorderlyInteriorFitout,
  scriptLooksFlushGlazedSkin,
  scriptLooksOverDeepSurfaceGlass,
} from "./fitoutBrief";
import {
  assertFormSubstageWriteAllowed,
  formSubstagesAllDone,
  resolveCurrentFormSubstage,
  syncFormSubstageState,
} from "./formSubstage";
import { loadVoidSectionProbe } from "./voidSectionProbe";

function requireImg2(ctx: { img2thingjsRoot?: string }): string {
  if (!ctx.img2thingjsRoot) throw new Error("未配置 IMG2THINGJS_ROOT");
  return ctx.img2thingjsRoot;
}

function requireUserId(ctx: { img2UserId?: string }): string {
  return assertUserId(ctx.img2UserId || "admin");
}

function assertBlenderCase(caseDirPath: string): void {
  if (readModelingBackendFromDir(caseDirPath) !== "blender") {
    throw new Error(
      "本案不是 Blender 后端。请用 ThingJS 工具（img2thingjs_*），或新建时选择 Blender。",
    );
  }
}

export const img2blenderTools: ToolDefinition[] = [
  {
    name: "continue_img2blender_case",
    description:
      "【Blender 工作流】开始/恢复四阶段连跑：体块→结构→造型→材质。返回 bpy 脚本 Todo 与强制步骤。禁止用于 ThingJS 案。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string" },
      },
      required: ["case"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      if (ctx.autoPipelineAllowed === false) {
        return JSON.stringify(
          {
            ok: false,
            blocked: true,
            reason:
              "自动连跑已关闭：禁止 continue。请 read+write scripts/build_scene.py 做局改。",
          },
          null,
          2,
        );
      }
      const root = requireImg2(ctx);
      const name = String(args.case ?? "");
      const dir = caseDir(root, name, requireUserId(ctx));
      assertBlenderCase(dir);
      const result = await beginCaseContinue({
        root,
        userId: requireUserId(ctx),
        caseName: name,
        editorPort: ctx.img2thingjsEditorPort ?? 8787,
      });
      const equipment = isEquipmentCase(dir);
      return JSON.stringify(
        {
          ...result,
          workflow: equipment ? "img2equipment" : "img2blender",
          skill: equipment ? "img2equipment" : "img2blender",
          equipmentMode: equipment,
          writeTarget: "scripts/build_scene.py",
          forbiddenWrite: "src/createThingModel.js",
          stageLabels: equipment
            ? {
                blockout: "主体零件",
                "structural-pass": "中部零件",
                "form-refinement": "细部零件",
                "material-pass": "材质",
              }
            : undefined,
        },
        null,
        2,
      );
    },
  },
  {
    name: "inspect_img2blender_scene",
    description:
      "【Blender】体检 scripts/build_scene.py 与 exports/model.glb：当前 SCULPT_PASS、体块/结构/造型/材质 Todo。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string" },
      },
      required: ["case"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      const root = requireImg2(ctx);
      const name = String(args.case ?? "");
      const dir = caseDir(root, name, requireUserId(ctx));
      assertBlenderCase(dir);
      const bi = inspectBlenderCase({
        caseDir: dir,
        userId: requireUserId(ctx),
        caseName: name,
      });
      return JSON.stringify(
        {
          workflow: "img2blender",
          ...bi,
          hint:
            bi.hint +
            " 用 write_img2blender_scene 写 scripts/build_scene.py；体块直角盒；结构按主空组织选原语（连续带→插边推面；局部洞→Boolean；整层退台→分段/缩进），禁止 mass 全局 Bevel；造型才少量 Inset/Solidify。",
        },
        null,
        2,
      );
    },
  },
  {
    name: "read_img2blender_file",
    description:
      "【Blender】读取本案文本文件（如 scripts/build_scene.py、reviews/*、paint_facade_free.py）。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string" },
        path: {
          type: "string",
          description: "相对 case 根，如 scripts/build_scene.py",
        },
      },
      required: ["case", "path"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      const root = requireImg2(ctx);
      const name = String(args.case ?? "");
      const rel = String(args.path ?? "").replace(/\\/g, "/");
      const dir = caseDir(root, name, requireUserId(ctx));
      assertBlenderCase(dir);
      if (/(^|\/)createThingModel\.js$/i.test(rel)) {
        return "Blender 案不使用 createThingModel.js。请读 scripts/build_scene.py。";
      }
      const full = ensureInsideRoot(dir, rel);
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
        return `文件不存在: ${workspaceCaseRel(requireUserId(ctx), name)}/${rel}`;
      }
      if (fs.statSync(full).size > 400_000) return `文件过大: ${rel}`;
      return fs.readFileSync(full, "utf8");
    },
  },
  {
    name: "write_img2blender_scene",
    description:
      "【Blender】写 scripts/build_scene.py（或 geom_ops/paint）。写后自动 CLI→glb/blend/预览。禁止 createThingModel.js。" +
      "【写后验收锁】硬门禁过/文件变更后必须先 review_img2blender_stage，未验收禁止连写；验收失败只许一次 patch 纠正再复验，禁止在错稿上整文件叠改。" +
      "【防卡死】整文件 content 建议 <120 行/<8KB；结构/材质增量务必用 old_string+new_string 局部 patch，禁止一次塞超长脚本（上游会 consecutive whitespace 中断）。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string" },
        path: {
          type: "string",
          description:
            "默认 scripts/build_scene.py；也可 scripts/geom_ops.py / paint_facade_free.py",
        },
        content: {
          type: "string",
          description:
            "整文件替换。仅用于短脚本（blockout 骨架）。大改用 old_string/new_string。",
        },
        old_string: {
          type: "string",
          description: "局部替换：在现有文件中查找的原文（优先于整文件 content）",
        },
        new_string: {
          type: "string",
          description: "局部替换：替换为的新文",
        },
        replace_all: {
          type: "boolean",
          description: "old/new 时是否全部替换（默认 false，只替第一处）",
        },
      },
      required: ["case"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      const root = requireImg2(ctx);
      const name = String(args.case ?? "");
      let rel = String(args.path ?? "scripts/build_scene.py").replace(/\\/g, "/");
      const oldStr =
        args.old_string != null ? String(args.old_string) : "";
      const newStr =
        args.new_string != null ? String(args.new_string) : "";
      const patchMode = Boolean(oldStr) && args.new_string != null;
      let content = String(args.content ?? "");
      const dir = caseDir(root, name, requireUserId(ctx));
      assertBlenderCase(dir);

      if (patchMode) {
        const fullPatch = ensureInsideRoot(dir, rel);
        if (!fs.existsSync(fullPatch)) {
          throw new Error(
            `patch 失败：文件不存在 ${rel}。请先用短 content 整文件写出骨架，再用 old_string/new_string 增量改。`,
          );
        }
        const prev = fs.readFileSync(fullPatch, "utf8");
        if (!prev.includes(oldStr)) {
          throw new Error(
            `patch 失败：old_string 未在 ${rel} 中找到（须精确匹配，含缩进）。请 read_img2blender_file 后再 patch。`,
          );
        }
        const replaceAll = args.replace_all === true;
        content = replaceAll
          ? prev.split(oldStr).join(newStr)
          : prev.replace(oldStr, newStr);
        if (content === prev) {
          throw new Error("patch 无变化：检查 old_string/new_string 是否相同");
        }
      } else if (!content.trim()) {
        throw new Error(
          "缺少 content，或提供 old_string+new_string 做局部 patch。整文件 content 须短；大改用 patch。",
        );
      } else if (content.length > 14_000) {
        throw new Error(
          `整文件 content 过长（${content.length} 字符）。请拆成：① 短骨架 write ② 多次 old_string/new_string patch。避免上游 tool arguments whitespace 卡死。`,
        );
      }

      if (/(^|\/)createThingModel\.js$/i.test(rel)) {
        throw new Error(
          "【Blender 工作流】禁止写 createThingModel.js。请 write_img2blender_scene → scripts/build_scene.py。",
        );
      }
      if (
        !isBlenderScriptPath(rel) &&
        rel !== "scripts/geom_ops.py" &&
        !rel.endsWith("/geom_ops.py") &&
        rel !== "paint_facade_free.py" &&
        !rel.endsWith("/paint_facade_free.py") &&
        rel !== STRUCTURAL_PARTS_REL &&
        !rel.endsWith("/structural-parts.json")
      ) {
        // Allow only blender-related paths
        if (!rel.startsWith("scripts/") && !rel.startsWith("assets/") && !rel.startsWith("reviews/")) {
          throw new Error(
            `Blender 工作流只允许写 scripts/*、paint_facade_free.py、reviews/structural-parts.json、assets。收到: ${rel}`,
          );
        }
      }

      if (rel === STRUCTURAL_PARTS_REL || rel.endsWith("/structural-parts.json")) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(content);
        } catch {
          throw new Error("structural-parts.json 必须是合法 JSON");
        }
        const checked = validateStructuralPartsShape(parsed);
        if (!checked.ok) throw new Error(checked.error);
        const full = ensureInsideRoot(dir, STRUCTURAL_PARTS_REL);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        const saved = { ...checked.parts, case: checked.parts.case || name };
        fs.writeFileSync(full, JSON.stringify(saved, null, 2), "utf8");
        return `已写入 ${workspaceCaseRel(requireUserId(ctx), name)}/${STRUCTURAL_PARTS_REL}。下一步 write_img2blender_scene → scripts/build_scene.py（SCULPT_PASS=structural-pass），按主空组织选原语做真凹（连续带→推面；局部洞→Boolean）。`;
      }

      const full = ensureInsideRoot(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });

      if (
        rel === "paint_facade_free.py" ||
        rel.endsWith("/paint_facade_free.py")
      ) {
        const elevs = listEvidenceElevations(dir);
        const weakPaint = detectWeakSidePaint({
          paintContent: content,
          evidenceElevations: elevs,
          assetPngs: [],
        });
        if (weakPaint.weak) {
          throw new Error(`paint 被拒：${weakPaint.reason}`);
        }
        const scenePath = path.join(dir, "scripts", "build_scene.py");
        const sceneTxt = fs.existsSync(scenePath)
          ? fs.readFileSync(scenePath, "utf8")
          : "";
        const detailPol = modelingDetailPolicy(
          readModelingDetailFromDir(dir),
        );
        const sparseSide = detectSparseSideFacadePaint({
          paintContent: content,
          scriptContent: sceneTxt,
          maxWindowU: detailPol.sparseSideMaxWindowU,
        });
        if (sparseSide.weak) {
          throw new Error(`paint 被拒：${sparseSide.reason}`);
        }
        const weakDetail = detectWeakDetailPaint({
          paintContent: content,
          policy: detailPol,
        });
        if (weakDetail.weak) {
          throw new Error(`paint 被拒：${weakDetail.reason}`);
        }
      }

      if (isBlenderScriptPath(rel) || rel.endsWith("build_scene.py")) {
        const equipment = isEquipmentCase(dir);
        const before = inspectBlenderCase({
          caseDir: dir,
          userId: requireUserId(ctx),
          caseName: name,
        });
        assertWriteAllowedAfterAcceptance({
          caseDir: dir,
          needsStageReview: Boolean(before.needsStageReview),
          stageReviewFailed: Boolean(before.stageReviewFailed),
          stageReviewPending: before.stageReviewPending,
          patchMode,
          localPatch: ctx.autoPipelineAllowed === false,
        });
        const claimed = parseBlenderSculptPass(content);
        if (!equipment) {
          const massGate = assessMassAssemblyGate({
            script: content,
            equipment: false,
          });
          if (!massGate.ok) {
            throw new Error(
              `体块装配门禁未过（${massGate.assembly}/${massGate.gap}）：${massGate.reasons.slice(0, 2).join("；")}。` +
                "先定 MASS_ASSEMBLY（segmented|monolith|cluster|ring_continuous）；有缝就分段拼合，禁止一体轮廓切到共心尖点。",
            );
          }
          const briefGate = assessMassBriefGate({
            script: content,
            caseDir: dir,
            equipment: false,
          });
          if (!briefGate.ok) {
            throw new Error(
              `体块拆单门禁未过：${briefGate.reasons.slice(0, 2).join("；")}。` +
                `先写 ${MASS_BRIEF_REL.replace(/\\/g, "/")} 或声明 MASS_ASSEMBLY + MASS_COUNT≥2。`,
            );
          }
          const premature = detectPrematureBlockoutDetail(content);
          if (premature.hit) {
            throw new Error(
              `体块短迭代锁：${premature.reason}。只改 mass 外包络；Boolean/细部/材质留给后档。`,
            );
          }
        }
        if (
          claimed &&
          before.blockoutTodo &&
          blenderPassAtLeast(claimed, "structural-pass")
        ) {
          throw new Error(
            `禁止在空场景/未过体块上做结构：${before.hint} 先 SCULPT_PASS='blockout' 按 reference 从零写 mass-*（EMPTY_SCENE=False）。envelope=${JSON.stringify(before.envelope)} empty=${before.emptyScene}`,
          );
        }
        // Structural already released → forbid parking on structural-pass again.
        {
          const stDone = loadStageReview(dir, "structural");
          const stReleased =
            Boolean(stDone?.pass) &&
            (isStructuralBestEffortReview(stDone) ||
              isStageReviewValid({
                review: stDone,
                fingerprint: before.stageFingerprints?.structural || "",
                releasedLock: true,
              }));
          if (
            claimed === "structural-pass" &&
            stReleased &&
            !before.needsStructuralWork
          ) {
            throw new Error(
              "结构已验收放行（含 bestEffort）：禁止再写 SCULPT_PASS='structural-pass'。" +
                "立刻改写 SCULPT_PASS='form-refinement' 做口内 Fitout/立面细部；禁止空转 unstick 结构。",
            );
          }
        }
        if (
          claimed &&
          before.needsStructuralWork &&
          blenderPassAtLeast(claimed, "form-refinement")
        ) {
          throw new Error(
            `禁止跳档：结构未深化（对照 reference 的门窗/凹廊尚未真挖空）。当前只许 SCULPT_PASS='structural-pass'；手法自由，禁止跳 form/material。hint=${before.hint}`,
          );
        }
        if (
          claimed &&
          before.formTodo &&
          blenderPassAtLeast(claimed, "material-pass")
        ) {
          throw new Error(
            `禁止跳档：造型未过。当前只许 form-refinement：对照参考推敲立面（Solidify/Bevel/Inset/少量壳均可）；细部须上下咬合、禁止悬空细棍；图不清按建筑常识补；禁止墙面贴纸；禁止跳 material。hint=${before.hint}`,
          );
        }
        const stages = readPipelineStagesFromDir(dir);
        if (claimed === "structural-pass" && !stages.structural) {
          throw new Error(
            `本项目未启用结构档（阶段=${pipelineStagesLabel(stages)}）。勿写 SCULPT_PASS='structural-pass'。`,
          );
        }
        if (claimed === "form-refinement" && !stages.form) {
          throw new Error(
            `本项目未启用造型档（阶段=${pipelineStagesLabel(stages)}）。勿写 SCULPT_PASS='form-refinement'。`,
          );
        }
        if (claimed === "material-pass" && !stages.material) {
          throw new Error(
            `本项目未启用材质档（阶段=${pipelineStagesLabel(stages)}）。勿写 SCULPT_PASS='material-pass'。`,
          );
        }
        if (
          claimed === "form-refinement" ||
          claimed === "material-pass"
        ) {
          // Structural must be truly released: valid pass review + organization consistency.
          const stagesGate = readPipelineStagesFromDir(dir);
          if (stagesGate.structural) {
            const stReview = loadStageReview(dir, "structural");
            const fp = before.stageFingerprints?.structural || "";
            // Form/material rewrites change script mtime; a prior pass stays released
            // (releasedLock) so fingerprint drift cannot block re-entry to form.
            const structuralReleased = isStageReviewValid({
              review: stReview,
              fingerprint: fp,
              releasedLock: Boolean(stReview?.pass),
            });
            if (!structuralReleased) {
              throw new Error(
                equipment
                  ? "禁止进细部/材质：中部零件阶段验收尚未有效通过（需 review_img2blender_stage stage=structural）。"
                  : "禁止进造型/材质：结构阶段验收尚未有效通过（需 review_img2blender_stage stage=structural 且 pass）。" +
                      "组织方式未过关不得放行。连续失败≥4 可再 review 触发最高相似度兜底。",
              );
            }
            // Building-only: void organization. Equipment mid-parts use flanges/booleans, not facade bands.
            if (!equipment) {
              const org = checkVoidOrganizationConsistency(content);
              if (!org.ok && !isStructuralBestEffortReview(stReview)) {
                throw new Error(
                  `禁止进造型/材质（主空组织未过关）：${org.reason} 先回到 structural-pass 按声明组织重捏主空。` +
                    `若已多次结构失败，再 review_img2blender_stage(structural) 触发最高相似度兜底放行。`,
                );
              }
            }
          }
        }
        // Material requires form vision release — never skip form into material-pass.
        if (claimed === "material-pass" && stages.form) {
          const formReview = loadStageReview(dir, "form");
          const formFp = before.stageFingerprints?.form || "";
          const formReleased = isStageReviewValid({
            review: formReview,
            fingerprint: formFp,
            releasedLock: Boolean(formReview?.pass),
          });
          if (!formReleased) {
            throw new Error(
              equipment
                ? "禁止进材质：细部零件阶段验收尚未有效通过（需 review_img2blender_stage stage=form）。"
                : "禁止进材质：造型阶段验收尚未有效通过（需 review_img2blender_stage stage=form 且 pass）。" +
                    "连续失败≥4 可再 review 触发最高相似度兜底后再写 material-pass。",
            );
          }
          const foBrief = equipment ? null : loadFitoutBrief(dir);
          if (
            foBrief &&
            fitoutClassRequiresFill(foBrief.fitoutClass) &&
            !scriptHasFitoutInteriorCraft(content)
          ) {
            throw new Error(
              `禁止进材质：fitout-brief=${foBrief.fitoutClass} 要求口内 Fitout，脚本未见 fitout-deck/slab/back 等。先回 form-refinement 补口内填充（透明壳≠填充）。`,
            );
          }
          if (
            foBrief &&
            apertureSealRequiresGlazedSkin(foBrief.apertureSeal) &&
            !scriptHasGlazedApertureSkin(content)
          ) {
            throw new Error(
              `禁止进材质：apertureSeal=glazed_skin 要求 fitout-glass-skin-* 透明外口壳。平幕贴图级玻璃不应写 glazed_skin。`,
            );
          }
          if (foBrief) {
            const place = defaultGlassPlacement(
              foBrief.apertureSeal,
              foBrief.glassPlacement,
            );
            if (
              glassPlacementRequiresInset(place) &&
              apertureSealRequiresGlazedSkin(foBrief.apertureSeal) &&
              scriptLooksFlushGlazedSkin(content)
            ) {
              throw new Error(
                "禁止进材质：recess_lip 的 glass-skin 须内缩到凹口外沿（FITOUT_GLASS_SKIN_INSET）。表面幕墙应为 glassPlacement=surface。",
              );
            }
            if (
              place === "surface" &&
              scriptLooksOverDeepSurfaceGlass(content)
            ) {
              throw new Error(
                "禁止进材质：surface 玻璃被推入结构深处。须贴外皮/构架下（可 flush），声明 FITOUT_GLASS_PLACEMENT='surface'。",
              );
            }
          }
          if (
            foBrief &&
            fitoutClassRequiresFill(foBrief.fitoutClass) &&
            scriptLooksDisorderlyInteriorFitout(content)
          ) {
            throw new Error(
              "禁止进材质：口内 Fitout 零乱（歪斜楼板/杆件堆叠）。须近水平整齐分层 deck/slab。",
            );
          }
          const skinPaint = detectFacadeMappedOntoGlassSkin(content);
          if (skinPaint.bad) {
            throw new Error(`禁止进材质：${skinPaint.reason}`);
          }
          const sub = resolveCurrentFormSubstage({
            caseDir: dir,
            script: content,
            brief: foBrief,
            highDetail: modelingDetailPolicy(readModelingDetailFromDir(dir))
              .formRequiresExtraCraft,
          });
          if (!sub.allDone && !formSubstagesAllDone(sub.state)) {
            throw new Error(
              `禁止进材质：造型子阶段未齐（Fitout→环楼→点缀）。${sub.hint}`,
            );
          }
        }
        if (!equipment && claimed === "form-refinement") {
          const foBrief = loadFitoutBrief(dir);
          const detailPol = modelingDetailPolicy(
            readModelingDetailFromDir(dir),
          );
          const subGate = assertFormSubstageWriteAllowed({
            caseDir: dir,
            script: content,
            brief: foBrief,
            highDetail: detailPol.formRequiresExtraCraft,
          });
          // Legacy Fitout quality gates (inset / orderly) still apply every batch.
          if (foBrief) {
            const place = defaultGlassPlacement(
              foBrief.apertureSeal,
              foBrief.glassPlacement,
            );
            if (
              glassPlacementRequiresInset(place) &&
              apertureSealRequiresGlazedSkin(foBrief.apertureSeal) &&
              scriptLooksFlushGlazedSkin(content)
            ) {
              throw new Error(
                "form-refinement 被拒：recess_lip 须内缩 glass-skin（FITOUT_GLASS_SKIN_INSET）。幕墙/斜撑外皮应为 surface，可 flush。",
              );
            }
            if (
              place === "surface" &&
              scriptLooksOverDeepSurfaceGlass(content)
            ) {
              throw new Error(
                "form-refinement 被拒：surface 玻璃禁推进结构深处；贴外皮/构架下并声明 FITOUT_GLASS_PLACEMENT='surface'。",
              );
            }
            if (
              glassPlacementRequiresInset(place) &&
              apertureSealRequiresGlazedSkin(foBrief.apertureSeal) &&
              scriptHasGlazedApertureSkin(content) &&
              !scriptHasGlazedSkinInset(content)
            ) {
              throw new Error(
                "form-refinement 被拒：recess_lip 已有 glass-skin 但未见内缩声明；补 FITOUT_GLASS_SKIN_INSET。",
              );
            }
          }
          if (
            foBrief &&
            fitoutClassRequiresFill(foBrief.fitoutClass) &&
            scriptLooksDisorderlyInteriorFitout(content)
          ) {
            throw new Error(
              "form-refinement 被拒：口内 Fitout 须近水平整齐分层；禁止倾斜碎板/杆件堆叠冒充层板。",
            );
          }
          const skinPaint = detectFacadeMappedOntoGlassSkin(content);
          if (skinPaint.bad) {
            throw new Error(`form-refinement 被拒：${skinPaint.reason}`);
          }
          // High-detail full craft only on accent / final batch — Fitout/ring may be partial.
          if (detailPol.formRequiresExtraCraft && subGate.requireFullHighDetail) {
            const highForm = assessHighDetailFormCraft(content);
            if (!highForm.ok) {
              throw new Error(
                `form-refinement 被拒（造型·点缀/收束）：${highForm.reason} 禁止跳 material。`,
              );
            }
          } else if (
            !detailPol.formRequiresExtraCraft &&
            subGate.phase !== "fitout"
          ) {
            const hasFormFeat =
              /SOLIDIFY|solidify|inset|extrude|rooftop|roof-plant|设备间|阳台|balcony|glass-lobby|pavilion|弧面|pilotis|柱廊|curve|canopy|fitout-|FORM_SUBSTAGE/i.test(
                content,
              );
            if (!hasFormFeat) {
              throw new Error(
                "form-refinement 被拒：Boolean 次数不算造型。对照 reference 做门厅/阳台/出檐等几何，或 Solidify/Inset；细部须落地咬合（禁悬空细柱）；图不清按建筑类型常识补檐下/栏杆等简模；禁止跳 material 贴图交差。",
              );
            }
          }
          if (
            (content.match(/\bfacade-/g) || []).length > 8 &&
            !/bevel_edges|SOLIDIFY|solidify|inset|extrude/i.test(content)
          ) {
            throw new Error(
              "form-refinement 被拒：大量 facade-* 贴纸无厚度。对照参考用 Solidify/Bevel/Inset 深化。",
            );
          }
        }
        if (
          !equipment &&
          claimed === "material-pass" &&
          stages.form &&
          modelingDetailPolicy(readModelingDetailFromDir(dir))
            .formRequiresExtraCraft
        ) {
          const highForm = assessHighDetailFormCraft(content);
          if (!highForm.ok) {
            throw new Error(
              `material-pass 被拒：${highForm.reason} 先补真几何再贴图。`,
            );
          }
        }
        // Equipment: L0 exclusions + L1 case evidence (equipment-parts required).
        if (equipment && claimed) {
          const familyId = readEquipmentFamilyFromDir(dir);
          const caseParts = readEquipmentPartsFromDir(dir);
          const gate = assessEquipmentScriptGate({
            script: content,
            familyId,
            stage: claimed,
            caseParts,
          });
          if (!gate.ok) {
            throw new Error(
              `设备门禁未过（${familyId} / ${claimed}）：${gate.reasons.slice(0, 4).join("；")}`,
            );
          }
        }
        if (!equipment && claimed === "structural-pass") {
          const voidBriefAtWrite = loadVoidBrief(dir);
          if (voidBriefAtWrite) {
            const declAlign = alignScriptVoidDeclsToBrief({
              script: content,
              brief: voidBriefAtWrite,
            });
            if (!declAlign.ok) {
              throw new Error(
                `structural-pass 被拒（VOID 声明对抗 brief）：${declAlign.mismatches.slice(0, 3).join("；")}。` +
                  "立刻把 VOID_* 改成与 reviews/void-brief.json 一致。",
              );
            }
          }
          assertStructuralVoidStrategy({ script: content, caseDir: dir });
          const minimalVoid = isMinimalVoidBrief(voidBriefAtWrite);
          if (!minimalVoid && !scriptHasStructuralVoidCraft(content)) {
            throw new Error(
              "structural-pass 须含真凹/开口：按主空组织选原语（连续带→插边/推面；局部洞→Boolean DIFFERENCE；整层退台→分段/缩进）。禁止只堆深色假凹进。" +
                VOID_STRATEGY_DECLARE_HINT,
            );
          }
          const stack = detectBooleanStackRisk(content);
          if (stack.risk) {
            throw new Error(`structural-pass 被拒：${stack.reason}`);
          }
          const fitout = detectPrematureStructuralFitout(content);
          if (fitout.premature) {
            throw new Error(`structural-pass 被拒：${fitout.reason}`);
          }
          const edgeCtrl = detectDisplaceMissingEdgeControls(content);
          if (edgeCtrl.missing) {
            throw new Error(`structural-pass 被拒：${edgeCtrl.reason}`);
          }
          const strat = loadVoidStrategy(dir);
          if (
            strat?.requireRebuild &&
            strat.primitive === "displace" &&
            !/place_band_knots|insert_control_loops|VOID_BAND_KNOTS|densify_edges|add_edge_loops|inset_faces|push_band|loopcut|loop_cut/i.test(
              content,
            )
          ) {
            throw new Error(
              "structural-pass 被拒：策略已升级为 displace 整段重捏（requireRebuild）。" +
                "须 place_band_knots（折点 knots）后再 push_band；禁止均匀 densify 堆无关点，禁止局部 Boolean 对齐缺口。",
            );
          }
        }
        if (!equipment && claimed === "structural-pass") {
          const elevs = listEvidenceElevations(dir);
          const weakSide = detectWeakSideOpenings({
            script: content,
            evidenceElevations: elevs,
            envelopeD: before.envelope?.d ?? null,
          });
          if (weakSide.weak) {
            throw new Error(`structural-pass 被拒：${weakSide.reason}`);
          }
        }
        // Anti "空壳线框"：只禁「全员 mass + 四面/多层密窗网格」把楼挖成薄壳。
        // 允许多栋各做入口/窗带/竖槽/屋檐；结构细节必须有，不能只留光秃盒子。
        if (!equipment && claimed === "structural-pass") {
          const loopsAllMass =
            /for\s+\w+\s+in\s*\[[^\]]*startswith\(\s*['"]mass-/i.test(content) ||
            /for\s+\w+\s+in\s*\[[^\]]*o\.name\.startswith\(\s*['"]mass-/i.test(
              content,
            ) ||
            /for\s+\w+\s+in\s+[^\n]*objects[^\n]*mass-/i.test(content);
          const denseShellGrid =
            loopsAllMass &&
            (/for\s+side\s+in/.test(content) || /for\s+axis\s+in/.test(content)) &&
            (/for\s+level\s+in/.test(content) ||
              /range\(\s*\d+\s*\)/.test(content) ||
              /range\(\s*count/.test(content)) &&
            (/cut-window|cut_many|pitch|窗洞|window.?cut|BOOLEAN|boolean_difference|DIFFERENCE/i.test(
              content,
            ));
          if (denseShellGrid) {
            throw new Error(
              "structural-pass 被拒：禁止对全部 mass-* 做四面×多层密窗 Boolean（会挖成空壳线框）。" +
                "正确做法：每栋仍须有结构细节（入口凹进、窗带洞、竖槽、屋檐条），但每面用少量大切口/条带，不要网格密挖；细密窗格留给 material 贴图。",
            );
          }
        }
        if (
          claimed === "material-pass" &&
          !before.assetsMapsOnDisk
        ) {
          throw new Error(
            `material-pass 被拒：assets/ 无贴图（assetPngCount=${before.assetPngCount}）。先 write paint_facade_free.py 并跑出 ≥2 张 png，再挂图。`,
          );
        }
        if (
          claimed === "material-pass" &&
          before.assetsMapsOnDisk &&
          !/images\.load|ShaderNodeTexImage|load_image_mat/i.test(content)
        ) {
          throw new Error(
            "material-pass 必须 geom_ops.load_image_mat 或 images.load 挂 ./assets/*.png 到 mass-*；禁止只改 SCULPT_PASS。",
          );
        }
        if (claimed === "material-pass") {
          const brokenHang = detectBrokenMaterialHang({
            scriptContent: content,
            assetPngCount: before.assetPngCount,
          });
          if (brokenHang.bad) {
            throw new Error(`material-pass 被拒：${brokenHang.reason}`);
          }
        }
        if (claimed === "material-pass") {
          const elevs = listEvidenceElevations(dir);
          const paintPath = path.join(dir, "paint_facade_free.py");
          const paintTxt = fs.existsSync(paintPath)
            ? fs.readFileSync(paintPath, "utf8")
            : "";
          const assetDir = path.join(dir, "assets");
          const assetPngs = fs.existsSync(assetDir)
            ? fs.readdirSync(assetDir).filter((f) => /\.png$/i.test(f))
            : [];
          const weakPaint = detectWeakSidePaint({
            paintContent: paintTxt,
            evidenceElevations: elevs,
            assetPngs,
          });
          if (weakPaint.weak) {
            throw new Error(`material-pass 被拒：${weakPaint.reason}`);
          }
          const chaoticUv = detectChaoticFacadeUv({
            scriptContent: content,
          });
          if (chaoticUv.weak) {
            throw new Error(`material-pass 被拒：${chaoticUv.reason}`);
          }
          const weakUv = detectSharedGlobalFacadeUv({
            scriptContent: content,
          });
          if (weakUv.weak) {
            throw new Error(`material-pass 被拒：${weakUv.reason}`);
          }
          const weakAnnex = detectAnnexMaterialSkipped({
            scriptContent: content,
          });
          if (weakAnnex.weak) {
            throw new Error(`material-pass 被拒：${weakAnnex.reason}`);
          }
          const detailPol = modelingDetailPolicy(
            readModelingDetailFromDir(dir),
          );
          const sparseSide = detectSparseSideFacadePaint({
            paintContent: paintTxt,
            scriptContent: content,
            maxWindowU: detailPol.sparseSideMaxWindowU,
          });
          if (sparseSide.weak) {
            throw new Error(`material-pass 被拒：${sparseSide.reason}`);
          }
        }
        // Always reject — even if early SCULPT_PASS still says structural.
        if (scriptUsesPrincipledBsdfByName(content)) {
          throw new Error(
            "被拒：禁止 nodes.get('Principled BSDF') / 按显示名找 Principled（中文 Blender 会 AttributeError→材质死循环）。" +
              "必须用 geom_ops.load_image_mat，或 next(n for n in nodes if n.type=='BSDF_PRINCIPLED')。",
          );
        }
        // Perspective foreshortening → fake stepped tower heights.
        if (
          !claimed ||
          claimed === "blockout" ||
          claimed === "structural-pass" ||
          claimed === "form-refinement"
        ) {
          const stepHit = detectForeshorteningSteppedMassHeights(content);
          if (stepHit.stepped) {
            throw new Error(
              `structural/blockout 被拒（透视消解·${stepHit.kind || "mass"}）：${stepHit.reason}`,
            );
          }
        }
        if (
          claimed &&
          blenderPassAtLeast(claimed, "structural-pass") &&
          /open_mainfile/i.test(content) &&
          !/mass-podium|mass-tower|primitive_cube_add|add_box/i.test(content) &&
          before.templateDefaultEnvelope
        ) {
          throw new Error(
            "禁止只 open_mainfile 默认 blend 做 structural。先 rewrite blockout：按参考改 W/D/H 与 mass-* 组合，再结构 Boolean。",
          );
        }
      }

      if (isBlenderScriptPath(rel) || rel.endsWith("build_scene.py")) {
        const syn = checkPythonSyntax(content);
        if (!syn.ok && !syn.skipped) {
          throw new Error(
            `脚本 Python 语法错误被拒（未落盘）：${syn.error}。` +
              "请用 patch 修正 IndentationError/SyntaxError/TabError 后再 write；禁止提交半截缩进坏稿。",
          );
        }
        preserveLastGoodBeforeOverwrite(dir);
      }

      fs.writeFileSync(full, content, "utf8");

      const localPatch = ctx.autoPipelineAllowed === false;
      if (isBlenderScriptPath(rel) || rel.endsWith("build_scene.py")) {
        const inspect = await afterBlenderScriptWrite({
          caseDir: dir,
          userId: requireUserId(ctx),
          caseName: name,
          localPatch,
        });
        let formSubNote = "";
        if (
          /SCULPT_PASS\s*=\s*['"]form-refinement['"]/i.test(content) &&
          (inspect.build?.ok ?? true)
        ) {
          if (isEquipmentCase(dir)) {
            const sub = syncFormSubstageState({
              caseDir: dir,
              caseName: name,
              script: content,
            });
            formSubNote = `\n【设备细部】无建筑 Fitout/环楼/点缀；子阶段已旁路（accent=${sub.accent}）→ 零件齐后 review form`;
          } else {
            const foBrief = loadFitoutBrief(dir);
            const detailPol = modelingDetailPolicy(
              readModelingDetailFromDir(dir),
            );
            const sub = syncFormSubstageState({
              caseDir: dir,
              caseName: name,
              script: content,
              brief: foBrief,
              highDetail: detailPol.formRequiresExtraCraft,
            });
            const prog = resolveCurrentFormSubstage({
              caseDir: dir,
              script: content,
              brief: foBrief,
              highDetail: detailPol.formRequiresExtraCraft,
            });
            formSubNote = `\n【造型子阶段】fitout=${sub.fitout} ring=${sub.ring} accent=${sub.accent} → ${prog.allDone ? "可 review form" : prog.hint}`;
          }
        }
        let acceptanceLockNote = "";
        // ① 写后细核/体积完整性硬拒：先计入 streak；达阈值则 best-effort 放行，避免永禁 review 卡死。
        if (inspect.voidIntegrityFail) {
          const reason =
            inspect.voidIntegrityReason ||
            inspect.hint ||
            "结构体积完整性未过（细核/碎段/叠刀）";
          const lock = markHardGateRejectsReview({
            caseDir: dir,
            stage: "structural",
            reason,
          });
          const stall = structuralStallFailCount(lock);
          // Keep a candidate so hard-gate escape has a highest-similarity snapshot.
          try {
            const score = scoreStructuralSimilarity({
              confidence: 0.35,
              issues: [reason],
              script: content,
            });
            const prevCand = loadStructuralBestCandidate(dir);
            if (!prevCand || score >= prevCand.score) {
              saveStructuralBestCandidate(dir, {
                schema: "img2blender.structural-best-effort.v1",
                score,
                confidence: 0.35,
                issueCount: 1,
                fingerprint: `hard-gate-${stall}`,
                review: {
                  schema: "img2blender.stage-review.v1",
                  case: name,
                  stage: "structural",
                  pass: false,
                  issues: [reason],
                  fix: [
                    "减凹深或改 VOID_PRIMITIVE=displace / push_band 保连通",
                  ],
                  confidence: 0.35,
                  fingerprint: `hard-gate-${stall}`,
                  reviewedAt: new Date().toISOString(),
                  notes: "[hard-gate-candidate]",
                },
                failStreakAtSave: stall,
                updatedAt: new Date().toISOString(),
                note: "细核硬拒候选（尚未视觉验收）",
              });
            }
          } catch {
            /* candidate is best-effort */
          }
          {
            const beBrief = loadVoidBrief(dir);
            const beThresh = structuralBestEffortFailThreshold(beBrief);
            if (shouldForceStructuralBestEffort(dir, beBrief)) {
              const released = forceReleaseStructuralBestEffort({
                caseDir: dir,
                caseName: name,
                reason,
                fingerprint: inspect.stageFingerprints?.structural,
              });
              acceptanceLockNote =
                `\n【结构兜底放行】细核/体积硬拒已连续 ${released.streak} 次（阈值 ${beThresh}）：` +
                `已按最高相似度 bestEffort 放行结构（score=${released.score}）。` +
                `下一动作写 SCULPT_PASS='form-refinement'，禁止再空转 structural / 禁止再只验收。`;
            } else {
              acceptanceLockNote =
                `\n【写后细核硬拒】${reason.slice(0, 140)}（${stall}/${beThresh}）。` +
                `禁止 review_img2blender_stage；立刻 rewrite：减凹深或改 VOID_PRIMITIVE=displace/push_band 保连通。` +
                `达 ${beThresh} 次将自动兜底放行进造型。`;
            }
          }
        } else if (inspect.needsStageReview) {
          markWriteAwaitingReview({
            caseDir: dir,
            stage: inspect.stageReviewPending,
          });
          acceptanceLockNote =
            `\n【写后验收锁】下一动作只能 review_img2blender_stage(stage=${inspect.stageReviewPending || "blockout"})。` +
            `未验收禁止再 write；若同稿连续失败≥2，将禁空 review，必须先 patch 几何再复验。`;
        }
        return (
          `已${patchMode ? "patch" : "写入"} ${workspaceCaseRel(requireUserId(ctx), name)}/${rel} (${content.length} chars${patchMode ? ", 局部替换" : ""})。大改请继续用 old_string/new_string，勿整文件超长重写。` +
          `${formSubNote}${acceptanceLockNote}\n\n--- Blender 体检 ---\n` +
          JSON.stringify(
            {
              workflow: "img2blender",
              sculptPass: inspect.sculptPass,
              blockoutTodo: inspect.blockoutTodo,
              needsStructuralWork: inspect.needsStructuralWork,
              formTodo: inspect.formTodo,
              materialTodo: inspect.materialTodo,
              gateFailed: inspect.gateFailed,
              nextPass: inspect.nextPass,
              previewUrl: inspect.previewUrl,
              statusLabel: inspect.statusLabel,
              glbExists: inspect.glbExists,
              objectNames: inspect.objectNames,
              hasBooleanCut: inspect.hasBooleanCut,
              facadeCount: inspect.facadeCount,
              assetPngCount: inspect.assetPngCount,
              materialHungCount: inspect.materialHungCount,
              evidenceElevations: inspect.evidenceElevations,
              missingEvidenceElevations: inspect.missingEvidenceElevations,
              missingEvidenceMaps: inspect.missingEvidenceMaps,
              blockoutMultiViewOk: inspect.blockoutMultiViewOk,
              blockoutMultiViewIssues: inspect.blockoutMultiViewIssues,
              blockoutLikenessOk: inspect.blockoutLikenessOk,
              blockoutLikenessReasons: inspect.blockoutLikenessReasons,
              blockoutLikenessFixHints: inspect.blockoutLikenessFixHints,
              needsStageReview: inspect.needsStageReview,
              stageReviewPending: inspect.stageReviewPending,
              stageReviewFailed: inspect.stageReviewFailed,
              buildOk: inspect.build?.ok ?? null,
              buildError: inspect.buildError || null,
              hint: inspect.hint,
            },
            null,
            2,
          )
        );
      }

      // paint_facade_free.py: auto-run Python so assets/*.png land (same as build auto-CLI).
      if (
        rel === "paint_facade_free.py" ||
        rel.endsWith("/paint_facade_free.py")
      ) {
        const beforePaint = inspectBlenderCase({
          caseDir: dir,
          userId: requireUserId(ctx),
          caseName: name,
        });
        // Prevent material-loop: assets already ready but not hung → must hang, not re-paint.
        if (
          beforePaint.assetPngCount >= 2 &&
          (beforePaint.materialHungCount ?? 0) < 1 &&
          !beforePaint.formTodo &&
          !beforePaint.needsStructuralWork &&
          !beforePaint.blockoutTodo
        ) {
          throw new Error(
            `paint 被拒：assets 已有 ${beforePaint.assetPngCount} 张但 materialHung=0。` +
              `禁止再改 paint_facade_free.py 空转。立刻 write scripts/build_scene.py，SCULPT_PASS='material-pass'，` +
              `geom_ops.load_image_mat 挂 ./assets/*.png 到 mass-*。`,
          );
        }
        const painted = await runBlenderPaintFacade({ caseDir: dir });
        const inspect = inspectBlenderCase({
          caseDir: dir,
          userId: requireUserId(ctx),
          caseName: name,
        });
        if (!painted.ok) {
          return (
            `已写入 paint_facade_free.py，但自动执行未产出贴图：${painted.error}\n` +
            `stdout: ${(painted.stdout || "").slice(-300)}\n` +
            `下一步：修好 paint 脚本后再 write 一次（会自动重跑）。\n` +
            `体检: assetPngCount=${inspect.assetPngCount} materialTodo=${inspect.materialTodo} hint=${inspect.hint}`
          );
        }
        return (
          `已写入并执行 paint_facade_free.py → assets/ 现有 ${painted.pngCount} 张：${painted.pngNames.join(", ")}\n` +
          `【硬】下一动作只能挂图：write build_scene.py SCULPT_PASS='material-pass' + geom_ops.load_image_mat → mass-*。` +
          `禁止再写 paint；禁止只改 SCULPT_PASS。\n` +
          `体检: assetPngCount=${inspect.assetPngCount} materialHung=${inspect.materialHungCount} materialTodo=${inspect.materialTodo}`
        );
      }

      return `已写入 ${workspaceCaseRel(requireUserId(ctx), name)}/${rel} (${content.length} chars)`;
    },
  },
  {
    name: "run_img2blender_build",
    description:
      "【Blender】手动触发本机 CLI：blender --background --python scripts/build_scene.py → exports/model.glb。写脚本后通常已自动跑，仅补跑时用。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string" },
      },
      required: ["case"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      const root = requireImg2(ctx);
      const name = String(args.case ?? "");
      const dir = caseDir(root, name, requireUserId(ctx));
      assertBlenderCase(dir);
      const built = await runBlenderCaseBuild({ caseDir: dir });
      const bi = inspectBlenderCase({
        caseDir: dir,
        userId: requireUserId(ctx),
        caseName: name,
      });
      return JSON.stringify(
        {
          ok: built.ok,
          exitCode: built.exitCode,
          glbExists: built.glbExists,
          stderrTail: (built.stderr || "").slice(-800),
          inspect: bi,
        },
        null,
        2,
      );
    },
  },
  {
    name: "derive_img2equipment_parts",
    description:
      "【设备模式】看参考图写出 reviews/equipment-parts.json：主体/中部/细部三层零件清单。建筑案勿用。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string" },
        force: { type: "boolean" },
      },
      required: ["case"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      if (ctx.autoPipelineAllowed === false && args.force !== true) {
        return JSON.stringify({
          ok: false,
          blocked: true,
          reason: "局改模式禁止 derive；用户明示重做清单并 force 时除外。",
        });
      }
      const root = requireImg2(ctx);
      const name = String(args.case ?? "");
      const dir = caseDir(root, name, requireUserId(ctx));
      assertBlenderCase(dir);
      if (!isEquipmentCase(dir)) {
        throw new Error(
          "本案不是设备模式。请用 derive_img2blender_parts，或创建项目时选「工业设备」。",
        );
      }
      const existing = readEquipmentPartsFromDir(dir);
      const hasLists =
        (existing?.primaryList.length || 0) > 0 ||
        (existing?.midList.length || 0) > 0;
      if (hasLists && args.force !== true) {
        return JSON.stringify({
          ok: true,
          reused: true,
          path: EQUIPMENT_PARTS_REL,
          parts: existing,
          hint: "零件清单已有。按当前档 write scripts/build_scene.py（主体 blockout → 中部 structural → 细部 form → 材质）。",
        });
      }
      if (!ctx.llm?.apiKey) {
        throw new Error("derive 需要 LLM（vision）");
      }
      const images = loadCaseReferenceImages(dir, 6);
      if (!images.length) throw new Error("缺少 reference.png / references");
      const OpenAI = (await import("openai")).default;
      const familyHint = readEquipmentFamilyFromDir(dir);
      const parts = await deriveEquipmentPartsWithLlm({
        OpenAI,
        caseName: name,
        familyHint,
        imageDataUrls: images
          .map((im) => ({
            name: im.name || "ref",
            url: im.url || "",
          }))
          .filter((im) => im.url),
        llm: {
          apiKey: ctx.llm.apiKey,
          baseURL: ctx.llm.baseURL,
          model: ctx.llm.model,
        },
      });
      writeEquipmentPartsToDir(dir, parts);
      return JSON.stringify({
        ok: true,
        reused: false,
        path: EQUIPMENT_PARTS_REL,
        workflow: "img2equipment",
        family: parts.family,
        exteriorOnly: true,
        excludeSurroundings: true,
        hint:
          "零件清单已写入（证据优先：required=图上清晰可见）。禁止周边构架/脚手架与内部结构。按清单 write：主体→中部→细部→材质；图上没有的不发明。",
        parts,
      });
    },
  },
  {
    name: "derive_img2blender_parts",
    description:
      "【Blender】看参考图写出 reviews/structural-parts.json（几何凹凸清单）。结构档按此用 bpy Boolean/Inset 实现，不是 ThingJS mass 配方。设备案请用 derive_img2equipment_parts。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string" },
        force: { type: "boolean" },
      },
      required: ["case"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      if (ctx.autoPipelineAllowed === false && args.force !== true) {
        return JSON.stringify({
          ok: false,
          blocked: true,
          reason: "局改模式禁止 derive；用户明示重做清单并 force 时除外。",
        });
      }
      const root = requireImg2(ctx);
      const name = String(args.case ?? "");
      const dir = caseDir(root, name, requireUserId(ctx));
      assertBlenderCase(dir);
      if (isEquipmentCase(dir)) {
        return JSON.stringify({
          ok: false,
          redirected: true,
          reason:
            "设备模式请改用 derive_img2equipment_parts（主体/中部/细部零件清单），勿写建筑 structural-parts。",
          nextTool: "derive_img2equipment_parts",
        });
      }
      const existing = path.join(dir, STRUCTURAL_PARTS_REL);
      if (fs.existsSync(existing) && args.force !== true) {
        return JSON.stringify({
          ok: true,
          reused: true,
          path: STRUCTURAL_PARTS_REL,
          hint: "清单已有。立刻 write_img2blender_scene → scripts/build_scene.py（SCULPT_PASS=structural-pass）。",
        });
      }
      if (!ctx.llm?.apiKey) {
        throw new Error("derive 需要 LLM（vision）");
      }
      const images = loadCaseReferenceImages(dir, 6);
      if (!images.length) throw new Error("缺少 reference.png / references");
      const envelope = loadCaseEnvelopeSummary(dir);
      const parts = await deriveStructuralPartsWithLlm({
        llm: {
          apiKey: ctx.llm.apiKey,
          baseURL: ctx.llm.baseURL,
          model: ctx.llm.model,
        },
        caseName: name,
        images,
        envelope,
      });
      const rel = saveStructuralParts(dir, parts);
      return JSON.stringify({
        ok: true,
        reused: false,
        path: rel,
        workflow: "img2blender",
        hint: "清单已写入。建议先 derive_img2blender_void_brief；再按主空组织选原语做真凹（连续带→inset_faces/push_band；局部洞→Boolean；直角 mass，禁止全局 Bevel）；write_img2blender_scene。",
        parts,
      });
    },
  },
  {
    name: "derive_img2blender_void_brief",
    description:
      "【Blender】对照参考写出 reviews/void-brief.json（organization/bandCount/bandHeightsNorm/depthClass/wrapExtent/pitchFamily）。结构验收按此参数家族对齐；带数对但高程错也不够。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string" },
        force: { type: "boolean" },
      },
      required: ["case"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      const root = requireImg2(ctx);
      const name = String(args.case ?? "");
      const dir = caseDir(root, name, requireUserId(ctx));
      assertBlenderCase(dir);
      if (!ctx.llm?.apiKey) {
        throw new Error("derive void-brief 需要 LLM（vision）");
      }
      const brief = await deriveVoidBriefWithLlm({
        llm: {
          apiKey: ctx.llm.apiKey,
          baseURL: ctx.llm.baseURL,
          model: ctx.llm.model,
        },
        caseName: name,
        caseDir: dir,
        force: args.force === true,
      });
      return JSON.stringify(
        {
          ok: true,
          path: VOID_BRIEF_REL,
          workflow: "img2blender",
          brief,
          hint:
            "在 build_scene.py 声明 VOID_ORGANIZATION/VOID_PRIMITIVE，并建议同步 VOID_BAND_COUNT/VOID_BAND_HEIGHTS_NORM/VOID_DEPTH_CLASS/VOID_WRAP_EXTENT/VOID_PITCH_FAMILY；结构须参数家族同类（含高程）才过验收。",
        },
        null,
        2,
      );
    },
  },
  {
    name: "derive_img2blender_fitout_brief",
    description:
      "【Blender】对照参考写出 reviews/fitout-brief.json（fitoutClass/apertureSeal/needsRail/needsSoffit）。空腔读法+外口是否透明壳（非一律加壳；平幕可贴图）。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string" },
        force: { type: "boolean" },
      },
      required: ["case"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      const root = requireImg2(ctx);
      const name = String(args.case ?? "");
      const dir = caseDir(root, name, requireUserId(ctx));
      assertBlenderCase(dir);
      if (!ctx.llm?.apiKey) {
        throw new Error("derive fitout-brief 需要 LLM（vision）");
      }
      const brief = await deriveFitoutBriefWithLlm({
        llm: {
          apiKey: ctx.llm.apiKey,
          baseURL: ctx.llm.baseURL,
          model: ctx.llm.model,
        },
        caseName: name,
        caseDir: dir,
        force: args.force === true,
      });
      return JSON.stringify(
        {
          ok: true,
          path: FITOUT_BRIEF_REL,
          workflow: "img2blender",
          brief,
          hint:
            "造型声明 FITOUT_CLASS + FITOUT_APERTURE_SEAL + FITOUT_GLASS_PLACEMENT；surface=外皮/构架下可 flush；recess_lip 才内缩壳；幕墙/斜撑禁深推进；结构已放行禁止打回。",
        },
        null,
        2,
      );
    },
  },
  {
    name: "review_img2blender_stage",
    description:
      "【Blender·阶段验收 Agent】体块/结构/造型/材质硬门禁过关后多角度 vision 粗验。结构另验 void-brief 参数家族 + 截面探针；组织方向对不够。有立面证据逐向对照；仅一张参考则正面按图、背面按常理推理后验。pass 才放行；硬过≠放行。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string" },
        stage: {
          type: "string",
          enum: ["blockout", "structural", "form", "material"],
        },
      },
      required: ["case", "stage"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      const root = requireImg2(ctx);
      const name = String(args.case ?? "");
      const stageRaw = String(args.stage ?? "");
      if (!STAGE_REVIEW_REQUIRED.includes(stageRaw as StageReviewId)) {
        throw new Error(`stage 须为 ${STAGE_REVIEW_REQUIRED.join("|")}`);
      }
      const stage = stageRaw as StageReviewId;
      const dir = caseDir(root, name, requireUserId(ctx));
      assertBlenderCase(dir);
      const before = inspectBlenderCase({
        caseDir: dir,
        userId: requireUserId(ctx),
        caseName: name,
      });
      if (before.stageReviewPending && before.stageReviewPending !== stage) {
        throw new Error(
          `当前待验收是 ${before.stageReviewPending}，请先 review_img2blender_stage stage=${before.stageReviewPending}`,
        );
      }
      if (stage === "blockout" && before.blockoutTodo) {
        throw new Error(`blockout 硬门禁未过，不能验收。hint=${before.hint}`);
      }
      if (stage === "structural" && (before.blockoutTodo || before.needsStructuralWork)) {
        // Hard-red normally blocks review; after stall threshold allow one review /
        // the write path already auto-releases — still surface a clear error if not released.
        if (
          before.voidIntegrityFail &&
          shouldForceStructuralBestEffort(dir, loadVoidBrief(dir))
        ) {
          const released = forceReleaseStructuralBestEffort({
            caseDir: dir,
            caseName: name,
            reason:
              before.voidIntegrityReason ||
              before.hint ||
              "结构体积完整性未过",
            fingerprint: before.stageFingerprints?.structural,
          });
          return JSON.stringify(
            {
              ok: true,
              workflow: "img2blender",
              role: "stage-review-agent",
              review: released.review,
              summary: summarizeStageReview(released.review),
              bestEffortHardGateRelease: true,
              hint:
                `结构细核硬拒已达阈值：已 bestEffort 放行（streak=${released.streak}）。` +
                `下一动作写 form-refinement，禁止再空转 structural。`,
            },
            null,
            2,
          );
        }
        const stall = structuralStallFailCount(loadWriteAcceptanceLock(dir));
        const beThresh = structuralBestEffortFailThreshold(loadVoidBrief(dir));
        const thin =
          before.voidIntegrityFail
            ? `【写后细核硬拒】${before.voidIntegrityReason || before.hint}。禁止验收；先 write 减凹深或改 displace 保连通（${stall}/${beThresh}，达阈值自动兜底）。`
            : `结构硬门禁未过，不能验收。hint=${before.hint}`;
        throw new Error(thin);
      }
      if (
        stage === "form" &&
        (before.blockoutTodo || before.needsStructuralWork || before.formTodo)
      ) {
        throw new Error(`造型硬门禁未过，不能验收。hint=${before.hint}`);
      }
      if (
        stage === "material" &&
        (before.blockoutTodo ||
          before.needsStructuralWork ||
          before.formTodo ||
          before.materialTodo)
      ) {
        throw new Error(`材质硬门禁未过，不能验收。hint=${before.hint}`);
      }
      if (!ctx.llm?.apiKey) {
        throw new Error("阶段验收需要 LLM（vision）");
      }
      const fingerprint =
        before.stageFingerprints?.[stage] ||
        computeStageFingerprint({
          scriptMtimeMs: fs.existsSync(path.join(dir, "scripts", "build_scene.py"))
            ? fs.statSync(path.join(dir, "scripts", "build_scene.py")).mtimeMs
            : 0,
        });
      // ② 同指纹连续失败 ≥2：禁空 review，必须先改脚本。
      assertReviewAllowedAfterFails({
        caseDir: dir,
        stage,
        fingerprint,
      });
      // Hard prerequisite: multi-angle MODEL stills (front+rear[+right]) before vision review.
      // blockout/structural/form → gray Workbench; material → textured preview (not Cycles beauty).
      const orbit = await ensureStageReviewOrbitRenders({
        caseDir: dir,
        stage,
      });
      if (!orbit.ok) {
        throw new Error(
          `多角度验收失败：无法生成模型 orbit 截图（front/rear，mode=${orbit.mode || "?"}）。${orbit.error || ""} 请确认 exports/model.blend 或 model.glb 可用后再 review。`,
        );
      }
      const review = await runStageReviewWithLlm({
        llm: {
          apiKey: ctx.llm.apiKey,
          baseURL: ctx.llm.baseURL,
          model: ctx.llm.model,
        },
        caseName: name,
        caseDir: dir,
        stage,
        fingerprint,
      });
      const acceptance = markStageReviewCompleted({
        caseDir: dir,
        stage,
        pass: review.pass,
        fingerprint,
      });
      let voidEscalation: {
        escalated: boolean;
        forcedFix: string;
      } | null = null;
      if (stage === "structural" && !review.pass) {
        const scriptPath = path.join(dir, "scripts", "build_scene.py");
        const script = fs.existsSync(scriptPath)
          ? fs.readFileSync(scriptPath, "utf8")
          : "";
        const esc = escalateVoidStrategyAfterStructuralFail({
          caseDir: dir,
          script,
          issues: review.issues || [],
          fix: review.fix || [],
          consecutiveFails: acceptance.consecutiveReviewFails,
        });
        if (esc.escalated && esc.forcedFix) {
          voidEscalation = {
            escalated: true,
            forcedFix: esc.forcedFix,
          };
          review.fix = [esc.forcedFix, ...(review.fix || []).slice(0, 2)];
          review.issues = [
            "塑形原语可能选错：局部 Boolean 无法表达当前主空组织，须换 displace 整段重捏",
            ...(review.issues || []).slice(0, 3),
          ];
        }
      }
      const after = inspectBlenderCase({
        caseDir: dir,
        userId: requireUserId(ctx),
        caseName: name,
      });
      // Keep pipeline-status.json in sync with live inspect (esp. after material pass).
      try {
        writeBlenderPipelineStatus(dir, after);
      } catch {
        /* ignore */
      }
      // Vision pass but mesh thin-core / integrity still red → normally invalidate.
      // Keep best-effort (or streak-at-threshold) releases so 兜底 is not undone.
      if (
        stage === "structural" &&
        review.pass &&
        after.voidIntegrityFail
      ) {
        const reason =
          after.voidIntegrityReason ||
          "体积完整性未过（细核/碎段/叠刀）";
        const keepBestEffort =
          isStructuralBestEffortReview(review) ||
          shouldForceStructuralBestEffort(dir, loadVoidBrief(dir));
        if (keepBestEffort) {
          if (!isStructuralBestEffortReview(review)) {
            const forced = forceReleaseStructuralBestEffort({
              caseDir: dir,
              caseName: name,
              reason,
              fingerprint: review.fingerprint,
            });
            Object.assign(review, forced.review);
          } else {
            review.notes =
              `${review.notes || ""} [best-effort-kept-despite-void-integrity]`.trim();
            saveStageReview(dir, review);
          }
        } else {
          review.pass = false;
          review.bestEffort = false;
          review.issues = [
            `【写后细核硬拒】${reason}`,
            ...(review.issues || []).slice(0, 4),
          ];
          review.fix = [
            "减凹深或改 VOID_PRIMITIVE=displace / push_band 保连通；禁止只重复验收",
            ...(review.fix || []).slice(0, 3),
          ];
          review.notes = `${review.notes || ""} [void-integrity-hard-reject]`.trim();
          saveStageReview(dir, review);
          markHardGateRejectsReview({
            caseDir: dir,
            stage: "structural",
            reason,
          });
          throw new Error(
            `【写后细核硬拒】vision 虽过但网格体积完整性未过：${reason}。` +
              `已作废本次 pass；立刻 write 减凹深或改 displace（达 ${structuralBestEffortFailThreshold(loadVoidBrief(dir))} 次将兜底放行）。`,
          );
        }
      }
      const rebuild =
        voidEscalation?.escalated ||
        loadVoidStrategy(dir)?.requireRebuild === true;
      const mustWrite = acceptance.mustWriteBeforeNextReview;
      return JSON.stringify(
        {
          ok: true,
          workflow: "img2blender",
          role: "stage-review-agent",
          orbit,
          review,
          summary: summarizeStageReview(review),
          needsStageReview: after.needsStageReview,
          stageReviewPending: after.stageReviewPending,
          nextPass: after.nextPass,
          hint: after.hint,
          voidStrategy: loadVoidStrategy(dir),
          voidBrief: loadVoidBrief(dir),
          voidSectionProbe: loadVoidSectionProbe(dir),
          voidEscalation,
          acceptanceLock: {
            mustReviewBeforeNextWrite: acceptance.mustReviewBeforeNextWrite,
            mustWriteBeforeNextReview: acceptance.mustWriteBeforeNextReview,
            consecutiveReviewFails: acceptance.consecutiveReviewFails,
            note: acceptance.note,
          },
          nextAction: review.pass
            ? after.hint
            : mustWrite
              ? `【禁空验收】同稿已失败 ${acceptance.consecutiveReviewFails} 次：禁止再 review_img2blender_stage。立刻 write/patch scripts/build_scene.py 改几何，改完再复验。`
              : rebuild
                ? `验收未过且已触发【换原语】：允许整段重写主空（VOID_PRIMITIVE=displace），禁止再小步对齐局部缺口；改完立刻 review_img2blender_stage(stage=${stage})。`
                : `验收未过：只用 old_string/new_string 按 issues 纠正一刀，然后立刻再 review_img2blender_stage(stage=${stage})。禁止整文件叠改；同稿再失败将禁空 review。`,
        },
        null,
        2,
      );
    },
  },
  {
    name: "unstick_img2blender_case",
    description:
      "【Blender·死循环排障 Agent】监管空转/CLI超时/材质 hung=0：诊断根因并写出 reviews/unstick-diagnosis.json。assets 齐但缺挂图/kwargs 叠段时机械补写挂图并自动 rebuild。不弱化门禁。同一 fingerprint 仅一次；force=true 可重诊。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string" },
        force: {
          type: "boolean",
          description: "强制重诊（忽略同 fingerprint 一次限制）",
        },
      },
      required: ["case"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      const root = requireImg2(ctx);
      const name = String(args.case ?? "");
      const dir = caseDir(root, name, requireUserId(ctx));
      assertBlenderCase(dir);
      const inspect = inspectBlenderCase({
        caseDir: dir,
        userId: requireUserId(ctx),
        caseName: name,
      });
      const scriptPath = path.join(dir, "scripts", "build_scene.py");
      const scriptMtimeMs = fs.existsSync(scriptPath)
        ? fs.statSync(scriptPath).mtimeMs
        : 0;
      const cli = readBlenderCliStatus(dir);
      const fingerprint = computeUnstickFingerprint({
        hint: inspect.hint,
        nextPass: inspect.nextPass,
        scriptMtimeMs,
        materialHungCount: inspect.materialHungCount,
        assetPngCount: inspect.assetPngCount,
        cliOk: cli.ok,
        cliError: cli.error,
      });
      if (
        args.force !== true &&
        alreadyUnstuckSameFingerprint(dir, fingerprint)
      ) {
        const prev = loadUnstickDiagnosis(dir);
        return JSON.stringify(
          {
            ok: false,
            blocked: true,
            reason:
              "同一卡住指纹已排障过一次仍未推进。停止空转；按 reviews/unstick-diagnosis.json 人工改几何后新开一句，或 force=true 重诊。",
            fingerprint,
            diagnosis: prev ? summarizeUnstick(prev) : null,
            previous: prev,
          },
          null,
          2,
        );
      }
      const diagnosis = diagnoseUnstick({
        caseName: name,
        caseDir: dir,
        inspect,
        recentFingerprint: fingerprint,
      });
      let rebuild: Awaited<ReturnType<typeof runBlenderCaseBuild>> | null = null;
      let afterInspect = inspect;
      let hardGateRelease: ReturnType<
        typeof forceReleaseStructuralBestEffort
      > | null = null;
      // Structural thin-core deadlock: if stall streak already at threshold, release.
      if (
        (diagnosis.rootCause === "void_integrity" ||
          inspect.voidIntegrityFail) &&
        shouldForceStructuralBestEffort(dir, loadVoidBrief(dir)) &&
        !isStructuralBestEffortReview(loadStageReview(dir, "structural"))
      ) {
        hardGateRelease = forceReleaseStructuralBestEffort({
          caseDir: dir,
          caseName: name,
          reason:
            inspect.voidIntegrityReason ||
            diagnosis.evidence?.[0] ||
            "结构体积完整性未过",
          fingerprint: inspect.stageFingerprints?.structural,
        });
        afterInspect = inspectBlenderCase({
          caseDir: dir,
          userId: requireUserId(ctx),
          caseName: name,
        });
      }
      // Generic: mechanical hang must not stop at plan — rebuild so hung updates.
      if (diagnosis.autoPatched) {
        rebuild = await runBlenderCaseBuild({ caseDir: dir });
        afterInspect = inspectBlenderCase({
          caseDir: dir,
          userId: requireUserId(ctx),
          caseName: name,
        });
      }
      return JSON.stringify(
        {
          ok: true,
          workflow: "img2blender",
          role: "unstick-agent",
          diagnosis,
          summary: summarizeUnstick(diagnosis),
          structuralBestEffortRelease: hardGateRelease
            ? {
                pass: hardGateRelease.review.pass,
                streak: hardGateRelease.streak,
                score: hardGateRelease.score,
              }
            : null,
          autoRebuild: diagnosis.autoPatched
            ? {
                ok: rebuild?.ok ?? false,
                glbExists: rebuild?.glbExists ?? false,
                materialHungCount: afterInspect.materialHungCount,
                stderrTail: (rebuild?.stderr || "").slice(-600),
              }
            : null,
          hint: hardGateRelease
            ? `细核硬拒已达兜底阈值：结构已 bestEffort 放行。下一动作写 form-refinement，禁止再空转 structural。`
            : diagnosis.autoPatched
            ? rebuild?.ok
              ? `机械挂图+CLI 已成功（hung=${afterInspect.materialHungCount}）。下一动作：review_img2blender_stage(stage=material)。禁止再叠写挂图。`
              : `机械挂图已写入但 CLI 未过：${(rebuild?.stderr || "").slice(0, 200)}。禁止再叠写 kwargs；短 patch 后 run_img2blender_build。`
            : diagnosis.forceWrite
              ? "立刻按 fixPlan write_img2blender_scene → scripts/build_scene.py"
              : "立刻按 fixPlan 执行（可能先 review_img2blender_stage）",
        },
        null,
        2,
      );
    },
  },
];

/** Tool names exposed only / primarily for Blender workflow. */
export const IMG2_BLENDER_TOOL_NAMES = new Set(
  img2blenderTools.map((t) => t.name),
);

/** ThingJS-only tools that must be hidden on Blender cases. */
export const THINGJS_ONLY_TOOL_NAMES = new Set([
  "continue_img2thingjs_case",
  "inspect_img2thingjs_factory",
  "capture_img2thingjs_preview",
  "write_img2thingjs_case_file",
  "get_img2thingjs_continue",
  "run_img2thingjs_cli",
  "list_img2thingjs_cases",
  "derive_img2thingjs_structural_parts",
]);

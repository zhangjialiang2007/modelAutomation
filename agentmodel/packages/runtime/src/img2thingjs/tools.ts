import fs from "node:fs";
import path from "node:path";
import type { ToolDefinition } from "../tools/builtin";
import {
  afterFactoryWrite,
  assertAiHandoffAllowed,
  assertUserId,
  beginCaseContinue,
  captureCasePreview,
  caseDir,
  detectBlockoutCameraUnlocked,
  diagnosePreviewCaptureFailure,
  ensureInsideRoot,
  ensureThingJsStageReviewOrbitRenders,
  getContinueBundle,
  inspectFactory,
  listCases,
  readCanonicalSkill,
  runCli,
  runGeometryHygiene,
  startEditor,
  workspaceCaseRel,
} from "./service";
import {
  afterBlenderScriptWrite,
  isBlenderScriptPath,
  readModelingBackendFromDir,
} from "./blender";
import {
  deriveStructuralPartsWithLlm,
  loadCaseEnvelopeSummary,
  loadCaseReferenceImages,
  loadStructuralParts,
  saveStructuralParts,
  STRUCTURAL_PARTS_REL,
  validateStructuralPartsShape,
} from "./structuralParts";
import {
  findFactorySiblingClone,
  findStructuralPartsSiblingClone,
  isCrossCaseIsolationSensitiveRel,
  paintRecipeFingerprint,
} from "./facadeUniqueness";
import {
  alreadyThingJsUnstuck,
  applyThingJsMechanicalMaterialHang,
  assertThingJsWriteAllowed,
  detectThingJsBlockoutStructuralCraft,
  detectThingJsFakeRecessBoxes,
  detectThingJsPrematureStructuralFitout,
  diagnoseThingJsUnstick,
  runThingJsStageReview,
  saveThingJsUnstick,
  thingJsFactoryFingerprint,
  thingJsQualitySelfCheck,
} from "./thingjsQuality";
import type { StageReviewId } from "./stageReview";

function isThingJsFactoryRel(rel: string): boolean {
  const n = rel.replace(/\\/g, "/").replace(/^\.\//, "");
  return /(^|\/)createThingModel\.js$/i.test(n);
}

function assertCaseIsolation(
  ctx: { img2ActiveCase?: string },
  requestedCase: string,
  relPath: string,
): void {
  const active = ctx.img2ActiveCase?.trim();
  if (!active) return;
  if (active === requestedCase) return;
  if (!isCrossCaseIsolationSensitiveRel(relPath)) return;
  throw new Error(
    `禁止跨案读写「${relPath}」：当前会话 case=${active}，请求 case=${requestedCase}。同参考图允许多案，但 factory/清单/paint/assets 必须各自独立。`,
  );
}

/** Reject writing a paint script that is recipe-identical to a sibling. */
function assertPaintNotSiblingClone(
  root: string,
  userId: string,
  caseName: string,
  paintContent: string,
): void {
  const dir = caseDir(root, caseName, userId);
  const userWs = path.dirname(dir);
  const localFp = paintRecipeFingerprint(paintContent, caseName);
  const siblings = fs.existsSync(userWs)
    ? fs
        .readdirSync(userWs, { withFileTypes: true })
        .filter(
          (d) =>
            d.isDirectory() && d.name !== caseName && !d.name.startsWith("."),
        )
        .map((d) => d.name)
    : [];
  for (const sib of siblings) {
    const sibPaint = path.join(userWs, sib, "paint_facade_free.py");
    if (!fs.existsSync(sibPaint)) continue;
    const sibRaw = fs.readFileSync(sibPaint, "utf8");
    if (paintRecipeFingerprint(sibRaw, sib) === localFp) {
      throw new Error(
        `拒写 paint_facade_free.py：配方与邻案 ${sib} 同构（改色/改格数仍算串用）。请只根据本 case reference.png 从零设计布局，禁止套旧案模板。`,
      );
    }
  }
}

function assertFactoryNotSiblingClone(
  root: string,
  userId: string,
  caseName: string,
  factoryContent: string,
): void {
  const dir = caseDir(root, caseName, userId);
  const hit = findFactorySiblingClone(
    path.dirname(dir),
    caseName,
    factoryContent,
    dir,
  );
  if (!hit) return;
  if (hit.kind === "factory-identity") {
    throw new Error(
      `拒写 createThingModel.js：与邻案 ${hit.siblingCase} 实质相同（仅改 case 名）。体块/结构/造型须本 case 独立编写。`,
    );
  }
  if (hit.kind === "factory-structural-recipe") {
    throw new Error(
      `拒写 createThingModel.js：structural-pass 配方与邻案 ${hit.siblingCase} 同构（参考图不同）。禁止抄邻案结构段。`,
    );
  }
  throw new Error(
    `拒写 createThingModel.js：form-refinement 配方与邻案 ${hit.siblingCase} 同构（参考图不同）。禁止抄邻案造型段。`,
  );
}

function assertPartsNotSiblingClone(
  root: string,
  userId: string,
  caseName: string,
  partsContent: string,
): void {
  const dir = caseDir(root, caseName, userId);
  const sib = findStructuralPartsSiblingClone(
    path.dirname(dir),
    caseName,
    partsContent,
    dir,
  );
  if (!sib) return;
  throw new Error(
    `拒写 structural-parts.json：清单与邻案 ${sib} 同构且参考图不同。请对本 case 参考重新 derive，禁止搬邻案清单。`,
  );
}

function requireUserId(ctx: { img2UserId?: string }): string {
  if (!ctx.img2UserId) {
    throw new Error("缺少登录用户（img2UserId）。请重新登录后再试。");
  }
  return assertUserId(ctx.img2UserId);
}

function requireImg2(ctx: { img2thingjsRoot?: string }): string {
  if (!ctx.img2thingjsRoot) {
    throw new Error(
      "未找到 img2thingjs 工程（期望 projects/img2thingjs）。请确认仓库完整，或设置 IMG2THINGJS_ROOT",
    );
  }
  return ctx.img2thingjsRoot;
}

/** 关连跑时拒写「整案推倒」：丢主量、缩成半截、新加翼楼/透明壳配方 */
function assertLocalPatchFactoryWrite(
  oldContent: string | null,
  newContent: string,
): void {
  if (!oldContent) return;
  const keepIds = [
    "mass-tower-shaft",
    "mass-pavilion",
    "mass-podium",
    "mass-base",
  ];
  for (const id of keepIds) {
    if (oldContent.includes(id) && !newContent.includes(id)) {
      throw new Error(
        `局改拒写：磁盘上已有 ${id}，新内容删掉了。只允许改用户点名的行/节点；禁止整文件按旧错误骨架重写。请先 read 当前文件再最小 diff。`,
      );
    }
  }
  if (
    newContent.length < Math.floor(oldContent.length * 0.55) &&
    oldContent.length > 800
  ) {
    throw new Error(
      "局改拒写：内容缩短过多（疑似整案重写）。请在现有 createThingModel.js 上只删/改用户点名的几行。",
    );
  }
  const wingRe = /mass-wing|wing-lip|ghost-shell|transparent[\s\S]{0,40}opacity:\s*0\.[12]/i;
  if (!wingRe.test(oldContent) && wingRe.test(newContent)) {
    throw new Error(
      "局改拒写：新内容新增翼楼/透明壳配方，但用户未点名要这些。局改只能 inset 或删指定 cue。",
    );
  }
  const fakeRecessRe =
    /mass-[a-z0-9-]*recess[\s\S]{0,200}new THING\.Box/i;
  if (!fakeRecessRe.test(oldContent) && fakeRecessRe.test(newContent)) {
    throw new Error(
      "局改拒写：禁止用 mass-*-recess 贴面盒子冒充内凹。请改 mass-podium* 的 depth/position 做真 inset，柱子放进悬挑虚空。",
    );
  }
}

export const img2thingjsTools: ToolDefinition[] = [
  {
    name: "start_img2thingjs_editor",
    description:
      "启动 img2thingjs 体块编辑器（editor/serve.py）。返回本机 URL，请用户在浏览器打开。",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async execute(_args, ctx) {
      const root = requireImg2(ctx);
      const result = await startEditor({
        root,
        editorPort: ctx.img2thingjsEditorPort ?? 8787,
      });
      return JSON.stringify(result, null, 2);
    },
  },
  {
    name: "list_img2thingjs_cases",
    description:
      "列出当前登录用户下 IMG2THINGJS_ROOT/workspace/<userId>/ 的 case（含是否已 handoff）。不要把 admin/test 用户目录当成 case 名。",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    async execute(_args, ctx) {
      const root = requireImg2(ctx);
      return JSON.stringify(listCases(root, requireUserId(ctx)), null, 2);
    },
  },
  {
    name: "get_img2thingjs_continue",
    description:
      "读取指定 case 的续做材料：AGENT_CONTINUE.md、editor-handoff、agent-run-request、continuePrompt。",
    parameters: {
      type: "object",
      properties: {
        case: {
          type: "string",
          description: "workspace 下的 case 目录名",
        },
      },
      required: ["case"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      const root = requireImg2(ctx);
      const name = String(args.case ?? "");
      return JSON.stringify(getContinueBundle(root, name, requireUserId(ctx)), null, 2);
    },
  },
  {
    name: "continue_img2thingjs_case",
    description:
      "开始/恢复某 case 的【整段自动连跑】。ThingJS：structural→form→material。Blender：体块→结构→造型→材质（写 scripts/build_scene.py）。仅当用户点「继续生成」或明确说继续/连跑时调用。局改时禁止调用。",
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
              "自动连跑已关闭或处于局改模式：禁止 continue_img2thingjs_case。请直接 read+write 当前后端脚本（ThingJS: createThingModel.js / Blender: scripts/build_scene.py）做局部修改；需要整段连跑时请打开「自动连跑」。",
          },
          null,
          2,
        );
      }
      const root = requireImg2(ctx);
      const name = String(args.case ?? "");
      const result = await beginCaseContinue({
        root,
        userId: requireUserId(ctx),
        caseName: name,
        editorPort: ctx.img2thingjsEditorPort ?? 8787,
      });
      return JSON.stringify(result, null, 2);
    },
  },
  {
    name: "derive_img2thingjs_structural_parts",
    description:
      "看参考图生成 reviews/structural-parts.json。只分析结构几何：凹与凸都必须按照片判定（架空出挑/外框/压檐=凸，退进/虚空=凹）；禁止把该凸写成凹或发明百分比凹进。必须填 recessHints + protrusionHints。局改/关连跑时禁止调用（除非用户明示重做清单）。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string" },
        force: {
          type: "boolean",
          description: "已有清单时是否强制重写（默认 false）",
        },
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
              "自动连跑已关闭或局改模式：禁止 derive。请基于现有 structural-parts.json 与 createThingModel.js 只做局部 inset；若清单确错，请用户明示「重做清单」并打开自动连跑后再 derive。",
          },
          null,
          2,
        );
      }
      const root = requireImg2(ctx);
      const name = String(args.case ?? "");
      const force = Boolean(args.force);
      const dir = caseDir(root, name, requireUserId(ctx));
      if (!fs.existsSync(dir)) throw new Error(`case 不存在: ${name}`);

      const existing = loadStructuralParts(dir);
      if (existing && !force) {
        // Blockout already cleared → agent must write factory, not re-derive in a loop.
        let blockDerive = false;
        try {
          const snap = inspectFactory(
            root,
            name,
            requireUserId(ctx),
            ctx.img2thingjsEditorPort ?? 8787,
          );
          blockDerive = Boolean(
            !snap.blockoutTodo &&
              !snap.blockoutWeak &&
              (snap.needsStructuralWork || snap.structuralTodo),
          );
        } catch {
          blockDerive = false;
        }
        return JSON.stringify(
          {
            ok: !blockDerive,
            blocked: blockDerive,
            reused: true,
            path: STRUCTURAL_PARTS_REL,
            parts: existing,
            hint: blockDerive
              ? "清单已有且体块已过。禁止再 derive。立刻 write_img2thingjs_case_file → src/createThingModel.js（SCULPT_PASS='structural-pass'），按本清单建 mass-*。"
              : "已有清单。若参考图更新请 force:true 重派生。下一步按清单写 createThingModel.js structural。",
          },
          null,
          2,
        );
      }

      if (!ctx.llm?.apiKey || !ctx.llm?.model) {
        throw new Error(
          "derive 需要 LLM（apiKey+model）。请在聊天配置中填好模型后再调用，或手动 write reviews/structural-parts.json",
        );
      }

      const images = loadCaseReferenceImages(dir, 4);
      if (!images.length) {
        throw new Error("无参考图：请先有 reference.png 或 references/*");
      }

      const factoryPath = path.join(dir, "src", "createThingModel.js");
      const factory = fs.existsSync(factoryPath)
        ? fs.readFileSync(factoryPath, "utf8")
        : "";
      const massingAuthority = /editor-handoff/.test(factory)
        ? "editor-handoff"
        : undefined;
      const envelope = loadCaseEnvelopeSummary(dir);

      const parts = await deriveStructuralPartsWithLlm({
        llm: {
          apiKey: ctx.llm.apiKey,
          baseURL: ctx.llm.baseURL,
          model: ctx.llm.model,
        },
        caseName: name,
        images,
        massingAuthority,
        envelope,
      });
      const rel = saveStructuralParts(dir, parts);
      const inspect = inspectFactory(root, name, requireUserId(ctx), ctx.img2thingjsEditorPort ?? 8787,
      );
      return JSON.stringify(
        {
          ok: true,
          reused: false,
          path: rel,
          imageCount: images.length,
          images: images.map((i) => i.name),
          envelope,
          parts,
          inspect: {
            needsStructuralWork: inspect.needsStructuralWork,
            hasStructuralPartsManifest: inspect.hasStructuralPartsManifest,
            structuralPartsMatchOk: inspect.structuralPartsMatchOk,
            structuralPartsReasons: inspect.structuralPartsReasons,
            structuralPartsSoftWarnings: inspect.structuralPartsSoftWarnings,
            previewPass: inspect.previewPass,
          },
          hint:
            readModelingBackendFromDir(dir) === "blender"
              ? "清单已写入。下一步 write scripts/build_scene.py（SCULPT_PASS=structural-pass）；禁止写 createThingModel.js。"
              : "清单已写入（含 envelope）。structural 尺寸必须 = 编辑器盒子 × 比例；禁止另写绝对 W·H·D 重写外包络。ThingJS Box(w,h,d) Y-up。然后 write createThingModel.js。softWarnings 不拦连跑。",
        },
        null,
        2,
      );
    },
  },
  {
    name: "inspect_img2thingjs_factory",
    description:
      "检查 createThingModel.js：mass 拆分、薄板是否封死凹进、assets 贴图在盘、hygiene、可选 capture。门禁未过不得进下一档。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string" },
        capture: {
          type: "boolean",
          description:
            "是否立刻 Playwright 截图+cmp（默认 false；write 后会自动截）",
        },
      },
      required: ["case"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      const root = requireImg2(ctx);
      const name = String(args.case ?? "");
      const base = caseDir(root, name, requireUserId(ctx));
      if (readModelingBackendFromDir(base) === "blender") {
        const { inspectBlenderCase } = await import("./blender");
        const bi = inspectBlenderCase({
          caseDir: base,
          userId: requireUserId(ctx),
          caseName: name,
        });
        return JSON.stringify(
          {
            ...bi,
            hint:
              bi.hint +
              " 禁止 capture_img2thingjs_preview / 禁止写 createThingModel.js；只写 scripts/build_scene.py。",
          },
          null,
          2,
        );
      }
      let baseInspect = inspectFactory(root, name, requireUserId(ctx), ctx.img2thingjsEditorPort ?? 8787,
      );
      const hygiene = await runGeometryHygiene(root, name, requireUserId(ctx));
      let capture:
        | Awaited<ReturnType<typeof captureCasePreview>>
        | undefined;
      if (args.capture === true) {
        capture = await captureCasePreview({
        root,
        userId: requireUserId(ctx),
        caseName: name,
          passId: baseInspect.previewPass,
          factoryMtimeMs: baseInspect.mtimeMs,
        });
        baseInspect = {
          ...baseInspect,
          captureOk: capture.captureOk,
          capturePass: capture.capturePass,
          capturePath: capture.capturePath,
          cmpPath: capture.cmpPath,
          captureReport: capture.captureReport,
        };
      }
      const gateHint = !hygiene.ok
        ? "hygieneOk=false：禁止进下一档，先修正 factory"
        : baseInspect.blockoutTodo
          ? baseInspect.blockoutStructuralCraft
            ? `体块未过（禁结构级特征）：${baseInspect.blockoutStructuralCraftReason || "删斜退台/螺旋廊；只留外包络 W·H·D"}`
            : `体块未过：${(baseInspect.blockoutLikenessReasons || []).slice(0, 2).join("；") || "须 Orthographic + 外包络几何"}`
        : baseInspect.needsStageReview
          ? baseInspect.stageReviewHint ||
            `硬门禁已过。立刻 review_img2thingjs_stage(stage=${baseInspect.stageReviewPending})`
          : baseInspect.needsStructuralWork
          ? baseInspect.fakeRecessBoxes
            ? `结构未过（假凹进）：${(baseInspect.fakeRecessReasons || []).slice(0, 1).join("") || "删 mass-*-recess；改 D/position"}`
            : baseInspect.prematureStructuralFitout
              ? `结构未过（Void→Fitout）：${baseInspect.prematureStructuralFitoutReason || "口内留给造型"}`
          : baseInspect.needsStructuralPartsManifest
            ? `结构未过：缺少 ${STRUCTURAL_PARTS_REL}。先 derive_img2thingjs_structural_parts 看参考图生成清单。`
            : baseInspect.structuralPartsMatchOk === false
              ? `结构未过（对照清单）：${(baseInspect.structuralPartsReasons || []).slice(0, 3).join("；")}`
              : baseInspect.structuralBelowEStandard || baseInspect.structuralFlatEnvelope
                ? `结构未过（缺清单匹配）：按参考图 derive + mass/cue；凹进比例不硬拦（现≈${((baseInspect.shaftRecessRatio ?? 0) * 100).toFixed(1)}% 仅提示）`
                : "结构未过：缺少主量 mass-tower-shaft|upper|mass-main + 次量（podium/base/atrium）；或仍在用 box-demo 粘土主楼。无图勿发明 crown。"
          : baseInspect.facadeSealsRecess
            ? "造型未过：facade-podium-front 封死柱廊/凹进，须 inset 或开洞"
            : baseInspect.formLacksRelief || baseInspect.formTodo
              ? !baseInspect.formSubstageAllDone
                ? `造型未过（子阶段）：${baseInspect.formSubstageHint || "Fitout→环楼→点缀"}`
              : baseInspect.formLacksRelief
                ? `造型未过：facade/form 分面仍偏少（现≈${baseInspect.formThingCount}），对照参考补 tower/podium/crown`
                : baseInspect.materialTodo
                  ? baseInspect.facadeMapsCollideWithSibling
                    ? `材质未过（禁止串案）：${((baseInspect.facadeCollisionReasons as string[]) || []).slice(0, 2).join("；") || "与邻案 reference/paint/assets 撞车"}`
                    : baseInspect.paintIgnoresFacadeParams
                      ? "材质未过：paint 未用本 case facade-params 的 front.wall RGB；禁止照搬邻案配方"
                  : baseInspect.usesReferenceAsMap
                    ? "材质未过：禁止 reference.png 直链；对照参考 Canvas 画 → 落盘 ./assets/ → 挂 facade-*"
                    : !baseInspect.hasCanvasMaps && !baseInspect.assetsMapsOnDisk
                      ? "材质未过：对照参考自行 Canvas 绘制贴近感，落盘 assets 后挂 facade-*（效果不限模板）"
                      : "可继续打磨当前未完成 pass"
                  : "可继续打磨当前未完成 pass（须整面 facade 分色分区）"
              : baseInspect.materialTodo
                ? baseInspect.assetsPaintedButNotHung
                  ? "材质未过：assets 已齐未挂 → unstick_img2thingjs_case 或 write 挂 ./assets/"
                : baseInspect.facadeMapsCollideWithSibling
                  ? `材质未过（禁止串案）：${((baseInspect.facadeCollisionReasons as string[]) || []).slice(0, 2).join("；") || "与邻案 reference/paint/assets 撞车"}`
                  : baseInspect.paintIgnoresFacadeParams
                    ? "材质未过：paint 未用本 case facade-params 的 front.wall RGB；禁止照搬邻案配方"
                : baseInspect.usesReferenceAsMap
                  ? "材质未过：禁止 reference.png 直链；对照参考 Canvas 画 → 落盘 ./assets/ → 挂 facade-*"
                  : !baseInspect.hasCanvasMaps && !baseInspect.assetsMapsOnDisk
                    ? "材质未过：对照参考自行 Canvas 绘制贴近感，落盘 assets 后挂 facade-*（效果不限模板）"
                    : "可继续打磨当前未完成 pass（须整面 facade / assets 贴图）"
                : capture && !capture.captureOk
                  ? "截图验收未过：captureOk=false，对照 cmp 后重写"
                  : baseInspect.floorTodo
                    ? "材质已过：须追加 name:\"floor\" 主楼底薄板（贴地、对齐 W×D、厚≈0.2）；禁止重做结构/造型/贴图"
                  : "主流程门禁通过（须已有 floor；仍建议人工对照 cmp）";
      return JSON.stringify(
        {
          ...baseInspect,
          hygieneOk: hygiene.ok,
          hygieneReport: hygiene.report.slice(0, 4000),
          gateHint,
          qualitySelfCheck: thingJsQualitySelfCheck(),
        },
        null,
        2,
      );
    },
  },
  {
    name: "read_img2thingjs_case_file",
    description: "读取 workspace/<case>/ 内文本文件（相对 case 根路径）。禁止读其它 case 的 factory/清单/paint/assets。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string" },
        path: {
          type: "string",
          description: "相对 case 目录，如 src/createThingModel.js",
        },
      },
      required: ["case", "path"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      const root = requireImg2(ctx);
      const name = String(args.case ?? "");
      const rel = String(args.path ?? "");
      assertCaseIsolation(ctx, name, rel);
      const base = caseDir(root, name, requireUserId(ctx));
      const full = ensureInsideRoot(base, rel);
      ensureInsideRoot(root, path.relative(root, full));
      if (!fs.existsSync(full)) return `文件不存在: ${workspaceCaseRel(requireUserId(ctx), name)}/${rel}`;
      const st = fs.statSync(full);
      if (!st.isFile()) return `不是文件: ${rel}`;
      if (st.size > 400_000) return `文件过大: ${rel}`;
      return fs.readFileSync(full, "utf8");
    },
  },
  {
    name: "write_img2thingjs_case_file",
    description:
      "写入 workspace/<case>/ 内文本文件。ThingJS：写 createThingModel.js 后自动体检+截图门禁。Blender：写 scripts/build_scene.py 后自动跑本机 Blender CLI→exports/model.glb 并按体块/结构/造型/材质四阶段门禁。禁止跨案写。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string" },
        path: { type: "string" },
        content: { type: "string" },
      },
      required: ["case", "path", "content"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      const root = requireImg2(ctx);
      const name = String(args.case ?? "");
      const rel = String(args.path ?? "").replace(/\\/g, "/");
      const content = String(args.content ?? "");
      assertCaseIsolation(ctx, name, rel);
      const base = caseDir(root, name, requireUserId(ctx));
      if (!fs.existsSync(base)) {
        throw new Error(`case 不存在: ${name}`);
      }
      if (
        rel === "paint_facade_free.py" ||
        rel.endsWith("/paint_facade_free.py")
      ) {
        assertPaintNotSiblingClone(root, requireUserId(ctx), name, content);
      }
      const isFactoryWrite = isThingJsFactoryRel(rel);
      if (isFactoryWrite) {
        if (readModelingBackendFromDir(base) === "blender") {
          throw new Error(
            "【Blender 后端硬拒】禁止写 createThingModel.js / ThingJS factory。" +
              "立刻改写：write_img2thingjs_case_file → scripts/build_scene.py（SCULPT_PASS=当前档）。" +
              "写后自动 CLI→exports/model.glb；预览 preview-glb.html（阶段截图）。" +
              "请 load_skill(img2blender)，不要再用 img2thingjs。",
          );
        }
        assertFactoryNotSiblingClone(root, requireUserId(ctx), name, content);
      }
      if (
        rel === STRUCTURAL_PARTS_REL ||
        rel.endsWith("/structural-parts.json")
      ) {
        assertPartsNotSiblingClone(root, requireUserId(ctx), name, content);
      }
      const full = ensureInsideRoot(base, rel);
      ensureInsideRoot(root, path.relative(root, full));
      fs.mkdirSync(path.dirname(full), { recursive: true });

      const isHandoffWrite =
        rel === "reviews/editor-handoff.json" ||
        rel.endsWith("/editor-handoff.json");
      if (isHandoffWrite) {
        assertAiHandoffAllowed({
          root,
          userId: requireUserId(ctx),
          caseName: name,
          handoffContent: content,
        });
      }

      let extra = "";
      if (
        rel === STRUCTURAL_PARTS_REL ||
        rel.endsWith("/structural-parts.json")
      ) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(content);
        } catch {
          throw new Error("structural-parts.json 必须是合法 JSON");
        }
        const checked = validateStructuralPartsShape(parsed);
        if (!checked.ok) throw new Error(checked.error);
        const saved = {
          ...checked.parts,
          case: checked.parts.case || name,
        };
        fs.writeFileSync(full, JSON.stringify(saved, null, 2), "utf8");
        const inspect = inspectFactory(root, name, requireUserId(ctx), ctx.img2thingjsEditorPort ?? 8787,
        );
        extra =
          "\n\n--- structural-parts 已验收 ---\n" +
          JSON.stringify(
            {
              path: STRUCTURAL_PARTS_REL,
              hasStructuralPartsManifest: inspect.hasStructuralPartsManifest,
              structuralPartsMatchOk: inspect.structuralPartsMatchOk,
              structuralPartsReasons: inspect.structuralPartsReasons,
              structuralPartsSoftWarnings: inspect.structuralPartsSoftWarnings,
              needsStructuralWork: inspect.needsStructuralWork,
              hint: inspect.structuralPartsMatchOk
                ? "清单与工厂已对齐（softWarnings 可忽略）。可继续 form/material。"
                : readModelingBackendFromDir(base) === "blender"
                  ? "下一步按清单 write scripts/build_scene.py（SCULPT_PASS=structural-pass），再过门禁。"
                  : "下一步按清单 write src/createThingModel.js（structural），再过门禁。",
            },
            null,
            2,
          );
        return `已写入 ${workspaceCaseRel(requireUserId(ctx), name)}/${rel}${extra}`;
      }

      const isFactory = isThingJsFactoryRel(rel);
      const isBlenderScript = isBlenderScriptPath(rel);
      const localPatch = ctx.autoPipelineAllowed === false;

      if (isFactory && localPatch) {
        const prev = fs.existsSync(full)
          ? fs.readFileSync(full, "utf8")
          : null;
        assertLocalPatchFactoryWrite(prev, content);
      }
      if (isFactory) {
        const cam = detectBlockoutCameraUnlocked(content);
        if (cam.unlocked) {
          throw new Error(
            `拒写 createThingModel.js：${cam.reasons[0] || "体块档须锁 Orthographic"}`,
          );
        }
        const sculptPass =
          content.match(/SCULPT_PASS\s*=\s*['"]([^'"]+)['"]/)?.[1] ?? null;
        const blockoutCraft = detectThingJsBlockoutStructuralCraft(
          content,
          sculptPass,
        );
        if (blockoutCraft.premature && !localPatch) {
          throw new Error(`拒写 createThingModel.js：${blockoutCraft.reason}`);
        }
        // Reject premature floor slab — only after material-pass with real maps.
        const writingFloor =
          /name:\s*['"]floor['"]/.test(content) ||
          /\bbox\s*\(\s*['"]floor['"]/.test(content);
        if (
          writingFloor &&
          !localPatch &&
          !/material-pass|surface|lighting|interaction|optimization/i.test(
            String(sculptPass || ""),
          )
        ) {
          throw new Error(
            "拒写 createThingModel.js：name:\"floor\" 只能在材质过关后追加。" +
              "当前应写 SCULPT_PASS='structural-pass'（体块已过）或先 review_img2thingjs_stage；禁止为交差提前铺地板。",
          );
        }
        const fake = detectThingJsFakeRecessBoxes(content);
        if (fake.fake && !localPatch) {
          throw new Error(`拒写 createThingModel.js：${fake.reason}`);
        }
        const premature = detectThingJsPrematureStructuralFitout(
          content,
          sculptPass,
        );
        if (premature.premature && !localPatch) {
          throw new Error(`拒写 createThingModel.js：${premature.reason}`);
        }
        // Write-after-review lock (ThingJS stage-review).
        if (!localPatch) {
          const pre = inspectFactory(
            root,
            name,
            requireUserId(ctx),
            ctx.img2thingjsEditorPort ?? 8787,
          );
          const patchMode =
            fs.existsSync(full) &&
            Math.abs(
              (fs.existsSync(full) ? fs.readFileSync(full, "utf8").length : 0) -
                content.length,
            ) < Math.max(800, content.length * 0.35);
          assertThingJsWriteAllowed({
            caseDir: base,
            needsStageReview: Boolean(pre.needsStageReview),
            stageReviewFailed: Boolean(pre.stageReviewFailed),
            stageReviewPending: pre.stageReviewPending,
            patchMode,
            localPatch,
          });
        }
      }

      fs.writeFileSync(full, content, "utf8");

      if (isBlenderScript) {
        const inspect = await afterBlenderScriptWrite({
          caseDir: base,
          userId: requireUserId(ctx),
          caseName: name,
          localPatch,
        });
        extra =
          "\n\n--- Blender 四阶段体检 ---\n" +
          JSON.stringify(
            {
              modelingBackend: "blender",
              localPatch,
              sculptPass: inspect.sculptPass,
              blockoutTodo: inspect.blockoutTodo,
              needsStructuralWork: inspect.needsStructuralWork,
              formTodo: inspect.formTodo,
              materialTodo: inspect.materialTodo,
              isStub: inspect.isStub,
              hasPodium: inspect.hasPodium,
              hasTower: inspect.hasTower,
              hasStructuralDetail: inspect.hasStructuralDetail,
              hasFormFacades: inspect.hasFormFacades,
              hasMaterialMaps: inspect.hasMaterialMaps,
              assetsMapsOnDisk: inspect.assetsMapsOnDisk,
              hasStructuralPartsManifest: inspect.hasStructuralPartsManifest,
              gateFailed: inspect.gateFailed,
              nextPass: inspect.nextPass,
              previewPass: inspect.previewPass,
              previewUrl: inspect.previewUrl,
              statusLabel: inspect.statusLabel,
              glbExists: inspect.glbExists,
              buildOk: inspect.build?.ok ?? null,
              buildError: inspect.buildError || null,
              hint: inspect.hint,
            },
            null,
            2,
          );
        return `已写入 ${workspaceCaseRel(requireUserId(ctx), name)}/${rel} (${content.length} chars)${extra}`;
      }

      if (isFactory) {
        const inspect = await afterFactoryWrite({
        root,
        userId: requireUserId(ctx),
        caseName: name,
          editorPort: ctx.img2thingjsEditorPort ?? 8787,
          localPatch,
        });
        const localHint =
          "局改已写入（未跑连跑截图/不推进下一档）。请用户刷新预览核对点名部位；禁止 continue / derive / 再整案 rewrite。";
        extra =
          "\n\n--- factory 体检 ---\n" +
          JSON.stringify(
            {
              localPatch,
              blockoutWeak: inspect.blockoutWeak,
              blockoutTodo: inspect.blockoutTodo,
              blockoutLikenessOk: inspect.blockoutLikenessOk,
              blockoutLikenessReasons: inspect.blockoutLikenessReasons,
              blockoutLikenessFixHints: inspect.blockoutLikenessFixHints,
              needsStructuralWork: inspect.needsStructuralWork,
              hasStructuralPartsManifest: inspect.hasStructuralPartsManifest,
              needsStructuralPartsManifest: inspect.needsStructuralPartsManifest,
              structuralPartsMatchOk: inspect.structuralPartsMatchOk,
              structuralPartsReasons: inspect.structuralPartsReasons,
              structuralPartsSoftWarnings: inspect.structuralPartsSoftWarnings,
              blockoutSoftWarnings: inspect.blockoutSoftWarnings,
              structuralFlatEnvelope: inspect.structuralFlatEnvelope,
              structuralBelowEStandard: inspect.structuralBelowEStandard,
              structuralCraftOk: inspect.structuralCraftOk,
              structuralCueMeshCount: inspect.structuralCueMeshCount,
              structuralLayeredPodium: inspect.structuralLayeredPodium,
              shaftRecessRatio: inspect.shaftRecessRatio,
              structuralTodo: inspect.structuralTodo,
              formTodo: inspect.formTodo,
              materialTodo: inspect.materialTodo,
              hasGroundFloor: inspect.hasGroundFloor,
              floorTodo: inspect.floorTodo,
              facadeSealsRecess: inspect.facadeSealsRecess,
              formLacksRelief: inspect.formLacksRelief,
              formReliefCount: inspect.formReliefCount,
              usesReferenceAsMap: inspect.usesReferenceAsMap,
              hasCanvasMaps: inspect.hasCanvasMaps,
              hasAssetsMaps: inspect.hasAssetsMaps,
              assetsMapsOnDisk: inspect.assetsMapsOnDisk,
              facadeMapsCollideWithSibling: inspect.facadeMapsCollideWithSibling,
              facadeCollisionReasons: inspect.facadeCollisionReasons,
              referenceCollidesWithSibling: inspect.referenceCollidesWithSibling,
              factoryCollidesWithSibling: inspect.factoryCollidesWithSibling,
              structuralPartsCollidesWithSibling:
                inspect.structuralPartsCollidesWithSibling,
              paintIgnoresFacadeParams: inspect.paintIgnoresFacadeParams,
              missingAssetMaps: inspect.missingAssetMaps,
              thingConstructorCount: inspect.thingConstructorCount,
              hasMassDecomposition: inspect.hasMassDecomposition,
              formThingCount: inspect.formThingCount,
              materialStyleCount: inspect.materialStyleCount,
              materialImageCount: inspect.materialImageCount,
              hygieneOk: inspect.hygieneOk,
              captureOk: inspect.captureOk,
              capturePass: inspect.capturePass,
              capturePath: inspect.capturePath,
              cmpPath: inspect.cmpPath,
              gateFailed: localPatch ? false : inspect.gateFailed,
              nextPass: localPatch ? null : (inspect.nextPass ?? null),
              previewUrl: inspect.previewUrl,
              hygieneReport: inspect.hygieneReport,
              captureReport: inspect.captureReport,
              hint: localPatch
                ? localHint
                : inspect.gateFailed
                  ? inspect.blockoutTodo
                    ? (() => {
                          const reasons = inspect.blockoutLikenessReasons || [];
                          const infra = reasons.some((r) =>
                            /评分脚本失败|基础设施超时|CLI 超时|IndentationError/i.test(
                              String(r),
                            ),
                          );
                          if (inspect.factoryBootBroken) {
                            return `factory 无法启动预览：${(inspect.factoryBootBrokenReasons || []).slice(0, 2).join("；")}。先 rewrite createThingModel.js。`;
                          }
                          if (infra) {
                            return `体块评分基建失败：${reasons.slice(0, 2).join("；")}。禁止改 factory / 禁止空转 capture；修脚本后再评。`;
                          }
                          return `体块剪影未过：${reasons.slice(0, 2).join("；") || "对照 cmp-blockout"}。fixHints：${(inspect.blockoutLikenessFixHints || []).slice(0, 2).join("；")}。禁止写 handoff；对照 cmp 改后再 capture。`;
                        })()
                    : inspect.facadeSealsRecess
                    ? "薄板封死凹进：把 facade-podium-front 退到柱廊 inset 深度或分段开洞后重写。"
                    : inspect.formOccludesStructure
                      ? "造型盖住结构：冠部跟 crown2 退台贴皮；删除 full-depth relief/厚壳后再 write。"
                      : inspect.formLacksRelief
                        ? "造型过浅或分区不足：facade-tower + crown/podium；密窗格留给 material。"
                        : inspect.captureOk === false
                          ? "截图验收未过：检查 Playwright/预览是否能 __REVIEW_READY，对照 cmp 后重写本档。"
                          : "质量门禁未过：按 hygieneReport/captureReport 修正后再次 write，禁止进入下一档。"
                  : inspect.blockoutTodo
                    ? "体块未过：先过 blockout likeness 再写 handoff。"
                  : inspect.needsStructuralPartsManifest
                    ? `缺少 ${STRUCTURAL_PARTS_REL}：先 derive_img2thingjs_structural_parts。`
                    : inspect.structuralPartsCollidesWithSibling ||
                        inspect.factoryCollidesWithSibling
                      ? `结构/造型串案：${(inspect.facadeCollisionReasons || []).slice(0, 3).join("；")}`
                    : inspect.structuralPartsMatchOk === false
                      ? `结构未过（对照参考图清单）：${(inspect.structuralPartsReasons || []).join("；")}`
                      : inspect.needsStructuralWork
                        ? "结构未过：按 structural-parts 清单重建 mass/cue；无清单则先 derive。"
                        : inspect.formOccludesStructure
                          ? "造型盖住结构：冠部跟 crown2 退台贴皮；删除 full-depth relief/厚壳。"
                          : inspect.formLacksRelief || inspect.formTodo
                              ? "造型未过：须 facade-* 分面（tower/crown/podium）；禁 style.image；禁盖住退台。"
                              : inspect.facadeMapsCollideWithSibling
                                ? `材质未过（禁止串案）：${(inspect.facadeCollisionReasons || []).join("；")}`
                                : inspect.paintIgnoresFacadeParams
                                  ? "材质未过：paint 必须嵌入本 case facade-params front.wall RGB；禁止套旧案模板。"
                              : inspect.usesReferenceAsMap
                                ? "材质未过：禁止 style.image=reference.png/references/*。"
                                : inspect.floorTodo
                                  ? "材质已过：在主楼底部追加 name:\"floor\"（贴地薄板，对齐主楼 W×D，厚≈0.2）；禁止重做结构/造型/贴图。"
                                : inspect.nextPass
                                  ? `本档通过后立刻继续 ${inspect.nextPass}（可多次打磨），禁止询问用户确认。对照 ${inspect.cmpPath ?? "cmp"}。`
                                  : "结构+造型+材质+底部 floor 楼板+截图门禁通过。请用户硬刷新 previewUrl 并对照 reference.png / cmp。",
            },
            null,
            2,
          );
      }

      return `已写入 ${workspaceCaseRel(requireUserId(ctx), name)}/${rel} (${content.length} chars)${extra}`;
    },
  },
  {
    name: "capture_img2thingjs_preview",
    description:
      "对指定 case/pass 做 Playwright 截图 → renders/<pass>.png，并生成 cmp-<pass>.png。write factory 后也会自动跑；需要单独复验时调用。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string" },
        pass: {
          type: "string",
          description:
            "默认用 inspect 的 previewPass；也可 structural-pass / form-refinement / material-pass",
        },
      },
      required: ["case"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      const root = requireImg2(ctx);
      const name = String(args.case ?? "");
      const base = caseDir(root, name, requireUserId(ctx));
      if (readModelingBackendFromDir(base) === "blender") {
        return JSON.stringify(
          {
            ok: false,
            blocked: true,
            modelingBackend: "blender",
            reason:
              "Blender 后端禁止 capture_img2thingjs_preview（那是 ThingJS Playwright）。" +
              "请 write scripts/build_scene.py；写后自动出 exports/model.glb 与 renders/blender-preview.png。" +
              "预览看 preview-glb.html 阶段截图。",
            next:
              "write_img2thingjs_case_file → scripts/build_scene.py（SCULPT_PASS=当前档）",
          },
          null,
          2,
        );
      }
      const inspect = inspectFactory(root, name, requireUserId(ctx), ctx.img2thingjsEditorPort ?? 8787,
      );
      const passId = String(args.pass ?? inspect.previewPass ?? "structural-pass");
      const result = await captureCasePreview({
        root,
        userId: requireUserId(ctx),
        caseName: name,
        passId,
        factoryMtimeMs: inspect.mtimeMs,
        scoreBlockout:
          passId === "blockout" ||
          inspect.blockoutLikenessRequired ||
          inspect.blockoutTodo,
      });
      const after = inspectFactory(
        root,
        name,
        requireUserId(ctx),
        ctx.img2thingjsEditorPort ?? 8787,
      );
      const factoryPath = path.join(
        caseDir(root, name, requireUserId(ctx)),
        "src",
        "createThingModel.js",
      );
      const factoryContent = fs.existsSync(factoryPath)
        ? fs.readFileSync(factoryPath, "utf8")
        : "";
      const bootDiag = !result.captureOk
        ? diagnosePreviewCaptureFailure({
            factoryContent,
            captureReport: result.captureReport,
            factoryBootBroken: after.factoryBootBroken,
            factoryBootBrokenReasons: after.factoryBootBrokenReasons,
          })
        : null;
      return JSON.stringify(
        {
          ...result,
          blockoutLikenessOk: after.blockoutLikenessOk,
          blockoutLikenessReasons: after.blockoutLikenessReasons,
          blockoutLikenessFixHints: after.blockoutLikenessFixHints,
          blockoutTodo: after.blockoutTodo,
          factoryBootBroken: after.factoryBootBroken,
          factoryBootBrokenReasons: after.factoryBootBrokenReasons,
          captureBootDiagnosis: bootDiag,
          previewUrl: after.previewUrl,
          hint: !result.captureOk
            ? bootDiag?.suspectFactory
              ? bootDiag.nextAction
              : "截图失败：先自查 factory 是否能加载（TDZ/错误 API）；排除后再查 playwright / __REVIEW_READY。"
            : after.blockoutTodo
              ? (() => {
                  const reasons = after.blockoutLikenessReasons || [];
                  const infra = reasons.some((r) =>
                    /评分脚本失败|基础设施超时|CLI 超时|IndentationError/i.test(
                      String(r),
                    ),
                  );
                  if (infra) {
                    return `体块评分基建失败（截图可能已成功）：${reasons.slice(0, 2).join("；")}。禁止改 factory / 禁止空转重 capture；先修 score_blockout_likeness。`;
                  }
                  return `体块剪影未过：禁止写 handoff。${(after.blockoutLikenessFixHints || reasons).slice(0, 2).join("；") || "对照 cmp 改 H/W"}`;
                })()
              : after.needsStructuralWork
                ? "体块已过关。立刻 write structural-pass（SCULPT_PASS=structural-pass，mass-*）；禁止再 capture/inspect 空转。"
              : "截图 OK：纯 AI 体块 likeness 已过时可写 handoff；对照 cmp 与 reference.png。",
        },
        null,
        2,
      );
    },
  },
  {
    name: "read_img2thingjs_canonical_skill",
    description:
      "分段读取权威 SKILL.md（默认每次约 12000 字符）。用 offset/nextOffset 翻页，不要一次读完。",
    parameters: {
      type: "object",
      properties: {
        offset: { type: "number", description: "字符偏移，默认 0" },
        limit: {
          type: "number",
          description: "读取长度，默认 12000，最大 40000",
        },
      },
      additionalProperties: false,
    },
    async execute(args, ctx) {
      const root = requireImg2(ctx);
      return readCanonicalSkill(root, {
        offset: typeof args.offset === "number" ? args.offset : 0,
        limit: typeof args.limit === "number" ? args.limit : 12_000,
      });
    },
  },
  {
    name: "derive_img2thingjs_facade_params",
    description:
      "【材质·禁止单独完工】抽样色/密度 → facade-params.json。不可替代 case 自绘；最终须 paint_facade_free.py 按参考特征画。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string", description: "case 名" },
        force: {
          type: "boolean",
          description: "覆盖已有 facade-params.json，默认 true",
        },
      },
      required: ["case"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      const root = requireImg2(ctx);
      const name = String(args.case ?? "").trim();
      if (!name) throw new Error("缺少 case");
      const dir = caseDir(root, name, requireUserId(ctx));
      if (!fs.existsSync(dir)) throw new Error(`case 不存在: ${name}`);
      const force = args.force !== false;
      const cliArgs = ["--workspace", workspaceCaseRel(requireUserId(ctx), name)];
      if (force) cliArgs.push("--force");
      const out = await runCli({
        root,
        script: "forge/stage3_build/derive_facade_params.py",
        args: cliArgs,
        timeoutMs: 60_000,
      });
      const paramsPath = path.join(dir, "reviews", "facade-params.json");
      let params: unknown = null;
      if (fs.existsSync(paramsPath)) {
        try {
          params = JSON.parse(fs.readFileSync(paramsPath, "utf8"));
        } catch {
          params = null;
        }
      }
      return JSON.stringify(
        {
          ok: true,
          case: name,
          paramsPath: `${workspaceCaseRel(requireUserId(ctx), name)}/reviews/facade-params.json`,
          faces: (params as { faces?: unknown } | null)?.faces ?? null,
          cli: out.slice(0, 4000),
          next: "gen_img2thingjs_facade_maps（会自动读 facade-params.json）→ 挂 ./assets/facade_*.png 到 facade-*",
        },
        null,
        2,
      );
    },
  },
  {
    name: "gen_img2thingjs_facade_maps",
    description:
      "【材质·禁止作终态】均匀冲孔生成器。material 必须对照参考写 case 的 paint_facade_free.py 自绘覆盖后再挂。本工具仅临时起步。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string", description: "case 名，如 editor-mass-20260908" },
        preset: {
          type: "string",
          description: "无 facade-params 时的回退预设，默认 office-tower（不推荐）",
        },
        frontCols: { type: "number" },
        frontRows: { type: "number" },
        sideCols: { type: "number" },
        rearCols: { type: "number" },
        writeManifest: {
          type: "boolean",
          description: "是否写 facade-maps-manifest.json，默认 true",
        },
        force: {
          type: "boolean",
          description: "覆盖已有 png，默认 true",
        },
        deriveIfMissing: {
          type: "boolean",
          description: "若无 facade-params.json 则先 derive，默认 true",
        },
      },
      required: ["case"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      const root = requireImg2(ctx);
      const name = String(args.case ?? "").trim();
      if (!name) throw new Error("缺少 case");
      const dir = caseDir(root, name, requireUserId(ctx));
      if (!fs.existsSync(dir)) throw new Error(`case 不存在: ${name}`);

      const paramsFile = path.join(dir, "reviews", "facade-params.json");
      const deriveIfMissing = args.deriveIfMissing !== false;
      if (!fs.existsSync(paramsFile) && deriveIfMissing) {
        await runCli({
          root,
          script: "forge/stage3_build/derive_facade_params.py",
          args: ["--workspace", workspaceCaseRel(requireUserId(ctx), name), "--force"],
          timeoutMs: 60_000,
        });
      }

      const preset = String(args.preset ?? "office-tower");
      const frontCols = Number(args.frontCols ?? 12);
      const frontRows = Number(args.frontRows ?? 14);
      const sideCols = Number(args.sideCols ?? 6);
      const rearCols = Number(args.rearCols ?? 14);
      const writeManifest = args.writeManifest !== false;
      const force = args.force !== false;

      const cliArgs = ["--workspace", workspaceCaseRel(requireUserId(ctx), name)];
      if (fs.existsSync(paramsFile)) {
        cliArgs.push("--params", `${workspaceCaseRel(requireUserId(ctx), name)}/reviews/facade-params.json`);
      } else {
        cliArgs.push(
          "--preset",
          preset,
          "--front-cols",
          String(frontCols),
          "--front-rows",
          String(frontRows),
          "--side-cols",
          String(sideCols),
          "--rear-cols",
          String(rearCols),
        );
      }
      if (writeManifest) cliArgs.push("--write-manifest");
      if (force) cliArgs.push("--force");

      const out = await runCli({
        root,
        script: "forge/stage3_build/gen_facade_maps.py",
        args: cliArgs,
        timeoutMs: 60_000,
      });

      const assetsDir = path.join(dir, "assets");
      const files = fs.existsSync(assetsDir)
        ? fs
            .readdirSync(assetsDir)
            .filter((f) => /\.png$/i.test(f))
            .sort()
        : [];

      return JSON.stringify(
        {
          ok: true,
          case: name,
          usedParams: fs.existsSync(paramsFile),
          paramsPath: fs.existsSync(paramsFile)
            ? `${workspaceCaseRel(requireUserId(ctx), name)}/reviews/facade-params.json`
            : null,
          assetsDir: `${workspaceCaseRel(requireUserId(ctx), name)}/assets`,
          pngFiles: files,
          cli: out.slice(0, 4000),
          hint: "把 facade-* 的 style.image 指向 ./assets/facade_tower_front.png 等；left/right 优先用 facade_tower_left/right.png。禁止 reference.png。",
        },
        null,
        2,
      );
    },
  },
  {
    name: "run_img2thingjs_cli",
    description:
      "在项目根执行白名单 Python 脚本。script 为相对 ROOT 路径；args 为参数数组。材质：本 case 的 workspace/<user>/<case>/paint_facade_free.py；可选 derive_facade_params / gen_facade_maps（不强制终态）。",
    parameters: {
      type: "object",
      properties: {
        script: {
          type: "string",
          description:
            "如 workspace/<user>/<case>/paint_facade_free.py、scripts/write_task_status.py、forge/stage3_build/derive_facade_params.py",
        },
        args: {
          type: "array",
          items: { type: "string" },
          description: "传给脚本的参数",
        },
      },
      required: ["script"],
      additionalProperties: false,
    },
    async execute(args, ctx) {
      const root = requireImg2(ctx);
      const script = String(args.script ?? "").replace(/\\/g, "/");
      const cliArgs = Array.isArray(args.args) ? args.args.map(String) : [];
      const active = ctx.img2ActiveCase?.trim();
      const paintMatch = script.match(
        /^workspace\/[\w-]+\/([\w-]+)\/paint_facade_free\.py$/i,
      );
      if (paintMatch && active && paintMatch[1] !== active) {
        throw new Error(
          `禁止跑邻案 paint：当前会话 case=${active}，脚本指向 ${paintMatch[1]}。只允许 python workspace/<user>/${active}/paint_facade_free.py`,
        );
      }
      return runCli({ root, script, args: cliArgs });
    },
  },
  {
    name: "review_img2thingjs_stage",
    description:
      "【ThingJS】硬门禁过后再做多角度阶段验收：先 Playwright/客户端 orbit 拍 review-top + 两转角，再用 vision 粗验（blockout|structural|form|material）。缺三图拒验；pass 才放行下一档。无 LLM 且 orbit+captureOk 可软过。",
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
      const stage = String(args.stage ?? "") as StageReviewId;
      const userId = requireUserId(ctx);
      const base = caseDir(root, name, userId);
      if (readModelingBackendFromDir(base) === "blender") {
        throw new Error(
          "Blender 案请用 review_img2blender_stage，不要用 review_img2thingjs_stage。",
        );
      }
      const inspect = inspectFactory(
        root,
        name,
        userId,
        ctx.img2thingjsEditorPort ?? 8787,
      );
      if (inspect.stageReviewPending && inspect.stageReviewPending !== stage) {
        throw new Error(
          `当前待验收是 ${inspect.stageReviewPending}，请先 review_img2thingjs_stage stage=${inspect.stageReviewPending}`,
        );
      }
      const passIdByStage: Record<StageReviewId, string> = {
        blockout: "blockout",
        structural: "structural-pass",
        form: "form-refinement",
        material: "material-pass",
      };
      const orbit = await ensureThingJsStageReviewOrbitRenders({
        root,
        userId,
        caseName: name,
        passId: passIdByStage[stage] || "blockout",
      });
      if (!orbit.ok) {
        throw new Error(
          `多角度验收失败：无法生成模型 orbit 截图（front/rear）。${orbit.error || ""} 请确认 preview 能 __REVIEW_READY 后再 review。`,
        );
      }
      const fp = thingJsFactoryFingerprint({
        mtimeMs: inspect.mtimeMs ?? 0,
        thingConstructorCount: inspect.thingConstructorCount,
        materialImageCount: inspect.materialImageCount,
        assetPngCount: inspect.assetsMapsOnDisk ? 2 : 0,
      });
      const ref = path.join(base, "reference.png");
      const review = await runThingJsStageReview({
        caseDir: base,
        caseName: name,
        stage,
        fingerprint: fp,
        llm: ctx.llm?.apiKey && ctx.llm?.model
          ? {
              apiKey: ctx.llm.apiKey,
              baseURL: ctx.llm.baseURL,
              model: ctx.llm.model,
            }
          : null,
        capturePath: inspect.capturePath,
        cmpPath: inspect.cmpPath,
        referencePath: fs.existsSync(ref) ? ref : null,
        captureOk: inspect.captureOk !== false,
      });
      const after = inspectFactory(
        root,
        name,
        userId,
        ctx.img2thingjsEditorPort ?? 8787,
      );
      return JSON.stringify(
        {
          ok: review.pass,
          review,
          orbitPaths: orbit.paths,
          orbitSource: orbit.source || null,
          needsStageReview: after.needsStageReview,
          stageReviewPending: after.stageReviewPending,
          nextPass: after.needsStageReview
            ? after.stageReviewPending
            : after.formTodo
              ? "form-refinement"
              : after.materialTodo
                ? "material-pass"
                : after.floorTodo
                  ? "floor"
                  : null,
          hint: review.pass
            ? after.needsStageReview
              ? `本档验收通过；下一待验 ${after.stageReviewPending}`
              : "验收通过，可按 continue/mandatory 进下一档"
            : `验收未过：${(review.issues || []).slice(0, 2).join("；")}。fix：${(review.fix || []).slice(0, 2).join("；")}`,
        },
        null,
        2,
      );
    },
  },
  {
    name: "unstick_img2thingjs_case",
    description:
      "【ThingJS】死循环排障：假凹进/口内过早 Fitout/薄板封凹/assets 未挂/gen_maps 终态/capture boot/stage-review。可机械挂图；禁止伪造过关 JSON。",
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
      const base = caseDir(root, name, requireUserId(ctx));
      if (readModelingBackendFromDir(base) === "blender") {
        throw new Error(
          "Blender 案请用 unstick_img2blender_case，不要用 unstick_img2thingjs_case。",
        );
      }
      const inspect = inspectFactory(
        root,
        name,
        requireUserId(ctx),
        ctx.img2thingjsEditorPort ?? 8787,
      );
      const factoryPath = path.join(base, "src", "createThingModel.js");
      const factoryContent = fs.existsSync(factoryPath)
        ? fs.readFileSync(factoryPath, "utf8")
        : "";
      const formSub = {
        fitout: inspect.formSubstageFitout,
        ring: inspect.formSubstageRing,
        accent: inspect.formSubstageAccent,
        allDone: inspect.formSubstageAllDone,
        hint: inspect.formSubstageHint || "",
        glassPlacement: inspect.glassPlacement,
      };
      let diag = diagnoseThingJsUnstick({
        caseName: name,
        caseDir: base,
        factoryContent,
        sculptPass: inspect.sculptPass,
        facadeSealsRecess: inspect.facadeSealsRecess,
        assetsPaintedButNotHung: inspect.assetsPaintedButNotHung,
        proceduralMapsOnly: inspect.proceduralMapsOnly,
        factoryBootBroken: inspect.factoryBootBroken,
        captureOk: inspect.captureOk,
        formSubstage: formSub,
        needsStageReview: inspect.needsStageReview,
        stageReviewPending: inspect.stageReviewPending,
        hint: inspect.stageReviewHint || undefined,
        blockoutStructuralCraft: inspect.blockoutStructuralCraft,
        blockoutStructuralCraftReason: inspect.blockoutStructuralCraftReason,
      });
      if (alreadyThingJsUnstuck(base, diag.fingerprint)) {
        return JSON.stringify(
          {
            ok: false,
            blocked: true,
            reason: "同一卡住指纹已排障过一次；请先按上次 fixPlan 改几何/挂图，勿空转 unstick。",
            diagnosis: diag,
          },
          null,
          2,
        );
      }
      let autoPatched = false;
      let autoPatchDetail = "";
      if (diag.rootCause === "material_hung" && factoryContent) {
        const hang = applyThingJsMechanicalMaterialHang({
          caseDir: base,
          factoryContent,
        });
        if (hang.patched) {
          fs.writeFileSync(factoryPath, hang.content, "utf8");
          autoPatched = true;
          autoPatchDetail = hang.detail;
          const afterWrite = await afterFactoryWrite({
            root,
            userId: requireUserId(ctx),
            caseName: name,
            editorPort: ctx.img2thingjsEditorPort ?? 8787,
            localPatch: false,
          });
          diag = {
            ...diag,
            autoPatched: true,
            autoPatchDetail,
            evidence: [...diag.evidence, autoPatchDetail],
            fixPlan: [
              "机械挂图已写入；下一动作 review_img2thingjs_stage(stage=material) 或继续 capture",
              ...diag.fixPlan,
            ],
          };
          saveThingJsUnstick(base, diag);
          return JSON.stringify(
            {
              ok: true,
              autoPatched: true,
              diagnosis: diag,
              inspect: {
                assetsPaintedButNotHung: afterWrite.assetsPaintedButNotHung,
                materialTodo: afterWrite.materialTodo,
                captureOk: afterWrite.captureOk,
                needsStageReview: afterWrite.needsStageReview,
              },
              hint: "机械挂图完成；立刻 review 或对照 cmp，禁止再空转 paint。",
            },
            null,
            2,
          );
        }
      }
      saveThingJsUnstick(base, diag);
      return JSON.stringify(
        {
          ok: true,
          autoPatched,
          diagnosis: diag,
          selfCheck: thingJsQualitySelfCheck(),
          hint: diag.fixPlan[0] || "按 fixPlan 最短 patch",
        },
        null,
        2,
      );
    },
  },
];

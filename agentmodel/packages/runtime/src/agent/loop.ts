import fs from "node:fs";
import path from "node:path";
import OpenAI from "openai";
import type {
  AgentConfig,
  AgentEvent,
  AgentUsage,
  ChatContent,
  ChatMessage,
  ContentPart,
  LlmConfig,
  ToolCall,
} from "../types";
import { contentText } from "../types";
import { SkillRegistry } from "../skills/registry";
import {
  builtinTools,
  toolsToOpenAI,
  type ToolDefinition,
} from "../tools/builtin";
import { SessionStore } from "../session/store";
import { img2thingjsTools } from "../img2thingjs/tools";
import {
  IMG2_BLENDER_TOOL_NAMES,
  THINGJS_ONLY_TOOL_NAMES,
  img2blenderTools,
} from "../img2thingjs/blenderTools";
import { cad2blenderTools } from "../img2thingjs/cad2blenderTools";
import { caseDir, diagnosePreviewCaptureFailure, inspectFactory } from "../img2thingjs/service";
import {
  afterBlenderScriptWrite,
  inspectBlenderCase,
  readModelingBackendFromDir,
} from "../img2thingjs/blender";
import { readProjectKindFromDir } from "../img2thingjs/campus";
import { inspectCadCase, isCadCase } from "../img2thingjs/cad2blender";
import { modelingDetailContinueBlock } from "../img2thingjs/modelingDetail";
import {
  loadCaseReferenceImages,
  loadCaseEvidenceImages,
  blockoutStrategyCopy,
} from "../img2thingjs/structuralParts";
import {
  buildUnstickNudge,
  computeUnstickFingerprint,
  diagnoseUnstick,
  loadUnstickDiagnosis,
  readBlenderCliStatus,
  shouldAllowAnotherUnstick,
  shouldEarlyUnstick,
} from "../img2thingjs/unstick";
import {
  fileToLlmDataUrl,
  shrinkChatImagesForLlm,
  shrinkDataUrlForLlm,
} from "../img2thingjs/llmImageShrink";

export type ChatImageInput = {
  /** data URL，如 data:image/png;base64,... */
  url: string;
  /** optional label for logs / continue prompts */
  name?: string;
};

/** Continue-mode inspect must match modeling backend (Blender ≠ ThingJS factory). */
function inspectForContinue(params: {
  blender: boolean;
  root: string;
  caseName: string;
  userId: string;
  editorPort: number;
}): ReturnType<typeof inspectFactory> {
  if (params.blender) {
    return inspectBlenderCase({
      caseDir: caseDir(params.root, params.caseName, params.userId),
      userId: params.userId,
      caseName: params.caseName,
    }) as unknown as ReturnType<typeof inspectFactory>;
  }
  return inspectFactory(
    params.root,
    params.caseName,
    params.userId,
    params.editorPort,
  );
}

function statusFingerprint(text: string): string {
  return text
    .replace(/https?:\/\/[^\s)`]+/g, "")
    .replace(/\/img2-editor\/[^\s)`]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240)
    .toLowerCase();
}

function isStatusOnlyBlurb(text: string): boolean {
  const t = text.trim();
  if (t.length < 20 || t.length > 2500) return false;
  // Classic form/material stall
  if (
    /结构已完成|造型未过|材质未过|formTodo|materialTodo|preview\.html\?pass=/i.test(
      t,
    ) &&
    !/write_img2thingjs|createThingModel|正在改|已写入/i.test(t)
  ) {
    return true;
  }
  // Pure-AI blockout completion report loop (repeats clay list + handoff + preview)
  if (
    (/粘土分体|massingFrozen|skipToPass|体块阶段完成|体块已完成|纯 AI 粗盒|source["']?\s*:\s*["']ai["']/i.test(
      t,
    ) ||
      (/box-podium|box-demo|box-crown/i.test(t) &&
        /editor-handoff|massingFrozen/i.test(t))) &&
    !/write_img2thingjs_case_file|SCULPT_PASS\s*=\s*['"]structural/i.test(t)
  ) {
    return true;
  }
  return false;
}

function loadBlockoutVisionImages(
  root: string,
  caseName: string,
  userId: string,
): ChatImageInput[] {
  const out: ChatImageInput[] = [];
  try {
    const caseFull = caseDir(root, caseName, userId);
    const cmp = path.join(caseFull, "renders", "cmp-blockout.png");
    if (fs.existsSync(cmp) && fs.statSync(cmp).size >= 2_000) {
      // Always shrink from disk — never base64 the full PNG then regex it (stack overflow).
      out.push({ url: fileToLlmDataUrl(cmp) });
    }
    // Blockout lock: captureView only (reference.png) — multi-view used in later passes.
    const ref = path.join(caseFull, "reference.png");
    if (fs.existsSync(ref) && fs.statSync(ref).size >= 8_000) {
      out.push({ url: fileToLlmDataUrl(ref) });
    }
  } catch {
    /* ignore */
  }
  return out.slice(0, 2).filter((im) => im.url.startsWith("data:image/"));
}

/** Equal evidence chain for structural / form / material forced nudges. */
function loadEvidenceVisionImages(
  root: string,
  caseName: string,
  userId: string,
  limit = 4,
): ChatImageInput[] {
  try {
    const imgs = loadCaseEvidenceImages(
      caseDir(root, caseName, userId),
      limit,
    );
    return shrinkChatImagesForLlm(
      imgs.map((im) => ({ url: im.url })),
      limit,
    );
  } catch {
    return [];
  }
}

function buildUserContent(
  text: string,
  images?: ChatImageInput[],
  opts?: { maxImages?: number },
): ChatContent {
  // Multi-view evidence needs up to 4 (front/rear/left/right); default 3 for casual chat.
  const maxImages = opts?.maxImages ?? 3;
  const imgs = shrinkChatImagesForLlm(images, maxImages);
  if (imgs.length === 0) return text;
  const parts: ContentPart[] = [];
  if (text.trim()) parts.push({ type: "text", text });
  else parts.push({ type: "text", text: "（用户发送了图片）" });
  const multiAttach = imgs.length >= 2;
  for (let i = 0; i < imgs.length; i++) {
    const img = imgs[i];
    const label = (img.name || "").trim() || `证据图 ${i + 1}`;
    parts.push({
      type: "text",
      text: multiAttach
        ? `【${label}】← 须纳入体块/结构/造型（多视角平等，禁止只摹一张）`
        : `【${label}】← 单图体块：锁主体个数与高宽比（勿空想侧立面）`,
    });
    parts.push({
      type: "image_url",
      image_url: { url: img.url, detail: "low" },
    });
  }
  return parts;
}

/**
 * Drop/shrink historical multimodal payloads so retries don't re-hit gateway size limits.
 * Keep images on the last 2 *user* turns that had images — not merely the last 2
 * messages (tool results would otherwise strip the force-nudge cmp/reference).
 */
function shrinkImagesInMessages(messages: ChatMessage[]): ChatMessage[] {
  const multimodalUserIdx: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role !== "user" || !Array.isArray(msg.content)) continue;
    if (msg.content.some((p) => p.type === "image_url")) {
      multimodalUserIdx.push(i);
    }
  }
  const keepIdx = new Set(multimodalUserIdx.slice(-2));

  return messages.map((msg, idx) => {
    if (!Array.isArray(msg.content)) return msg;
    const nextParts: ContentPart[] = [];
    for (const part of msg.content) {
      if (part.type !== "image_url") {
        nextParts.push(part);
        continue;
      }
      if (!keepIdx.has(idx)) {
        continue;
      }
      const url = shrinkDataUrlForLlm(part.image_url.url);
      nextParts.push({
        type: "image_url",
        image_url: { url, detail: "low" },
      });
    }
    if (!nextParts.length) {
      return { ...msg, content: contentText(msg.content) || "（附图已压缩省略）" };
    }
    // Dropped all images from an older multimodal user turn
    if (
      !keepIdx.has(idx) &&
      msg.content.some((p) => p.type === "image_url") &&
      !nextParts.some((p) => p.type === "image_url")
    ) {
      return {
        ...msg,
        content:
          (contentText(msg.content) || "").trim() +
          "\n（历史附图已省略以控制上下文体积；请以最近一轮附图/磁盘 reference·cmp 为准）",
      };
    }
    return { ...msg, content: nextParts };
  });
}

/**
 * Gateway error 2013: "tool call result does not follow tool call".
 * Happens when a turn was cancelled mid-tools — assistant has tool_calls but
 * missing matching role=tool messages (or orphan tool results).
 */
export function repairToolCallPairs(
  messages: ChatMessage[],
  fillReason = "工具调用未完成（已取消或中断）",
): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role === "tool") {
      // Orphan tool result (no pending assistant tool_calls ahead) — drop
      const prev = out[out.length - 1];
      const prevCalls = prev?.role === "assistant" ? prev.tool_calls : undefined;
      if (!prevCalls?.length && prev?.role !== "tool") {
        continue;
      }
      out.push(msg);
      continue;
    }

    if (msg.role === "assistant" && msg.tool_calls?.length) {
      out.push(msg);
      const needed = new Set(msg.tool_calls.map((c) => c.id).filter(Boolean));
      // Consume already-present following tool messages from source
      let j = i + 1;
      while (j < messages.length && messages[j].role === "tool") {
        const tid = messages[j].tool_call_id;
        if (tid && needed.has(tid)) {
          out.push(messages[j]);
          needed.delete(tid);
        }
        j += 1;
      }
      // Skip those tool msgs in outer loop by advancing — we'll re-walk via i
      // Actually we're building from i sequentially; mark consumed by jumping
      for (const id of [...needed]) {
        out.push({
          role: "tool",
          tool_call_id: id,
          content: fillReason,
        });
      }
      // Skip original trailing tool messages already copied
      i = j - 1;
      continue;
    }

    out.push(msg);
  }
  return out;
}

function sanitizeMessagesForLlm(messages: ChatMessage[]): ChatMessage[] {
  return shrinkImagesInMessages(repairToolCallPairs(messages));
}

function isClientRuntime(): boolean {
  const v = String(
    process.env.SKILLAGENT_CLIENT_MODE || process.env.CLIENT_MODE || "",
  )
    .trim()
    .toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

function buildSystemPrompt(catalog: string, img2Root?: string): string {
  const lines = [
    "你是一个可调用 Skill 的网页端 Agent。",
    "你有一组 skill（专用工作流说明）。匹配用户任务时，先用 load_skill 加载完整指引，再按其步骤执行。",
    "同一对话已加载过的 skill 禁止重复 load_skill；强制推进/催写轮次禁止用 load_skill 拖延，必须直接 write。",
    "不要编造未加载的 skill 内容。可用 list_skills 查看目录。",
    "通用文件读写仅限本仓库 .workspace；图生三维 case 文件必须用 img2thingjs_* 工具（ThingJS/Blender 共用工具名）。",
    "【后端分流·优先级】reviews/project-kind.json=cad → 必须 load_skill(cad2blender)；顺序 run_cad2blender_pipeline → derive_cad_semantics（LLM 读图→结论+建模方案，须向用户汇报）→ continue_cad2blender_case；禁止未分析就挤盒子、禁止全图挤墙、禁止 img2blender。",
    "非 CAD 且 modeling-backend=blender → load_skill(img2blender)，禁止 load_skill(img2thingjs)，禁止写 createThingModel.js。",
    "thingjs 后端 → load_skill(img2thingjs)。",
    "用户可在对话中发送参考图（多模态）；涉及图生三维时优先按图片立面意图执行，不要忽略附图。",
    "回答使用简洁中文，除非用户要求其他语言。",
    "",
    "## 可用 Skills",
    catalog,
  ];
  if (img2Root) {
    lines.push(
      "",
      "## img2thingjs / img2blender",
      `项目根默认: projects/img2thingjs（可用 IMG2THINGJS_ROOT 覆盖）`,
      "ThingJS 案：load_skill(img2thingjs)，读 Envelope freeze vs structural recess。",
      "Blender 案：load_skill(img2blender)；唯一脚本 scripts/build_scene.py；四阶段 SCULPT_PASS；交付 exports/model.glb + model.blend。",
      "CAD 案（projectKind=cad）：load_skill(cad2blender)；解析聚类 → derive 深读图纸写 cad-analysis（结论+方案）并汇报用户 → 再按方案 continue 建模；禁止跳过分析。",
      "【继续生成/连跑】才走 derive→structural→form→material 全流程。",
      "【Blender 后端】禁止写 createThingModel.js；写后自动 Blender CLI→exports/model.glb；未完成前预览以阶段截图为准。",
      "【自动连跑关 / 局部修改】：禁止 continue；禁止无明示 derive；禁止完整 structural 配方推倒重做；只 inset/改指定部位。",
      "编辑器交接（ThingJS）后全流程：先 derive_img2thingjs_structural_parts → structural-parts.json。",
      "structural：凹/凸对照参考图。结构未过禁止冲材质。",
      "阶段锁定：SCULPT_PASS 已离开某档后禁止倒车。",
      "截图失败（ThingJS）：优先 rewrite createThingModel.js；Blender 则修 build_scene.py 后重跑 CLI。",
      "form 要整面 facade；全阶段禁串案。",
      isClientRuntime()
        ? "禁止问「要不要做下一档」；材质过关即完成（客户端不追加 name:'floor'）；完成预览 ?pass=material-pass / preview-glb。"
        : "禁止问「要不要做下一档」；ThingJS 材质过关后加 name:'floor'；Blender 完成看 preview-glb + model.blend。",
    );
  }
  return lines.join("\n");
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw || "{}") as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** Case ids may include CJK (e.g. editor-mass-20261125请求112). */
const CONTINUE_CASE_TOKEN = "([^\\s\\]」\"']+)";

function extractContinueCase(
  message: string,
  priorMessages: ChatMessage[],
): string | null {
  const fromMsg =
    message.match(new RegExp(`\\[IMG2_CONTINUE\\]\\s*case=${CONTINUE_CASE_TOKEN}`)) ||
    message.match(new RegExp(`case「${CONTINUE_CASE_TOKEN}」`)) ||
    message.match(new RegExp(`case[=:]\\s*${CONTINUE_CASE_TOKEN}`));
  if (fromMsg?.[1]) return fromMsg[1].trim();

  for (let i = priorMessages.length - 1; i >= 0; i--) {
    const content = contentText(priorMessages[i]?.content);
    const m =
      content.match(
        new RegExp(`\\[IMG2_CONTINUE\\]\\s*case=${CONTINUE_CASE_TOKEN}`),
      ) || content.match(new RegExp(`case「${CONTINUE_CASE_TOKEN}」`));
    if (m?.[1]) return m[1].trim();
  }
  return null;
}

function isAutoPipelineMessage(message: string): boolean {
  if (message.includes("[IMG2_CONTINUE]")) return true;
  const t = message.trim();
  return /^(继续|接着做|往下做|继续做|自动连跑)([。.!！\s]*)$/.test(t);
}

/** User wants a local tweak — not full structural→form→material auto-run. */
function isLocalPatchMessage(message: string): boolean {
  if (isAutoPipelineMessage(message)) return false;
  if (message.includes("[IMG2_CONTINUE]")) return false;
  const t = message.trim();
  if (t.length < 2) return false;
  return /内凹|凹进|退进|加深|单独|只改|仅改|局部|这块|这个位置|这里|微调|改一下|恢复成原来|回滚|不要整段|不要重跑|不要连跑/i.test(
    t,
  );
}

function localPatchInstruction(caseHint: string | null): string {
  const c = caseHint ? ` case=${caseHint}` : "";
  return [
    `[IMG2_LOCAL_PATCH]${c}`,
    "用户只要局部修改（自动连跑已关或局改意图）。",
    "硬规则（违反即错误）：",
    "1) 禁止 continue_img2thingjs_case；禁止无用户明示就 derive_img2thingjs_structural_parts。",
    "2) 先 read 磁盘上的当前 createThingModel.js；只改用户点名的行/节点；最多 write 一次。",
    "3) 禁止按完整 structural 配方推倒重写；禁止凭对话里旧坏稿整文件 rewrite。",
    "4) 保留 mass-tower-shaft / mass-pavilion* 与 EXT 外包络；用户要内凹时必须真 inset（改 mass-podium* 的 D/position），柱落在悬挑虚空。",
    "5) 禁止用 mass-*-recess 深色贴面盒冒充内凹；禁止加翼楼/透明壳。",
    "6) 「删柱/删 soffit」= 只删那些 id 相关行。",
    "7) 不要问是否做 form/material；不要多轮连跑；改完即停。",
    "口令：关连跑=局改；局改=真 inset/删指定行，不重拆、不贴假凹进。",
  ].join("\n");
}

function autoPipelineOffInstruction(caseHint: string | null): string {
  const c = caseHint ? ` case=${caseHint}` : "";
  return [
    `[IMG2_AUTO_PIPELINE_OFF]${c}`,
    "用户已关闭「自动连跑」。",
    "硬规则：只推进用户当前这句话要求的最小改动（通常一档或一处 inset）；禁止整段 structural→form→material。",
    "禁止 continue_img2thingjs_case；禁止无明示 derive；禁止完整 structural 配方推倒重做。",
    "保留现有主量 mass-*；一次 write 后停止。先 read 磁盘再改，禁止凭旧坏稿整文件 rewrite。",
    "材质阶段：贴图必须先落盘到 assets/facade_*.png，再用 ./assets/... 相对路径挂到 facade-*；禁止 data: / 绝对 origin。",
    "口令：关连跑=局改；局改=inset/删指定行，不重拆。",
  ].join("\n");
}

function pipelineIncomplete(inspect: {
  needsStructuralWork: boolean;
  formTodo: boolean;
  materialTodo: boolean;
  floorTodo?: boolean;
  blockoutTodo?: boolean;
  needsStageReview?: boolean;
}): boolean {
  return (
    Boolean(inspect.blockoutTodo) ||
    inspect.needsStructuralWork ||
    inspect.formTodo ||
    inspect.materialTodo ||
    Boolean(inspect.floorTodo) ||
    Boolean(inspect.needsStageReview)
  );
}

/** Next factory write the agent must do — never idle on read/inspect at these gates. */
function getForcedAdvancePhase(inspect: {
  blockoutTodo?: boolean;
  blockoutWeak?: boolean;
  blockoutLikenessOk?: boolean;
  blockoutLikenessRequired?: boolean;
  needsStructuralWork?: boolean;
  needsStageReview?: boolean;
  stageReviewPending?: string | null;
  stageReviewFailed?: boolean;
  formTodo?: boolean;
  materialTodo?: boolean;
  floorTodo?: boolean;
  blockoutLikenessReasons?: string[];
  sculptPass?: string | null;
}):
  | "blockout"
  | "review"
  | "review-fix"
  | "structural"
  | "form"
  | "material"
  | "floor"
  | null {
  // Honor Todo evidence only. SCULPT_PASS string must NOT skip unfinished stages
  // (agent often writes material-pass while geometry is still two boxes).
  const likenessBroken = (inspect.blockoutLikenessReasons || []).some((r) =>
    /评分脚本失败|IndentationError|CLI 失败|score_blockout_likeness/i.test(r),
  );
  if (inspect.blockoutTodo || likenessBroken) {
    return "blockout";
  }
  if (
    inspect.blockoutLikenessRequired &&
    inspect.blockoutLikenessOk === false
  ) {
    return "blockout";
  }
  // Hard gate green ≠ release — accept before next stage writes.
  // Failed review → fix geometry first (avoid review-only spin).
  // Never force material while structural/form review is still pending/failed.
  if (inspect.needsStageReview) {
    const pending = String(inspect.stageReviewPending || "");
    if (pending === "structural" || pending === "form" || pending === "blockout") {
      return inspect.stageReviewFailed ? "review-fix" : "review";
    }
    return inspect.stageReviewFailed ? "review-fix" : "review";
  }
  if (inspect.needsStructuralWork) return "structural";
  if (inspect.formTodo) return "form";
  // Guard: sculpt claiming material must not skip unfinished form/structural todos.
  if (inspect.materialTodo) {
    if (inspect.needsStructuralWork || inspect.formTodo) return "form";
    return "material";
  }
  // Never force floor while still on blockout/structural SCULPT — that spam
  // was the OPC「思考中」deadlock (HUD: write structural; nudge: write floor).
  const sculpt = String(inspect.sculptPass || "").toLowerCase();
  if (
    inspect.floorTodo &&
    /material-pass|surface|lighting|interaction|optimization/.test(sculpt)
  ) {
    return "floor";
  }
  if (
    !sculpt ||
    sculpt === "blockout" ||
    /structural/.test(sculpt)
  ) {
    return "structural";
  }
  return null;
}

function buildForcedAdvanceNudge(params: {
  caseName: string;
  phase:
    | "blockout"
    | "review"
    | "review-fix"
    | "structural"
    | "form"
    | "material"
    | "floor";
  hasHandoff: boolean;
  /** reviews/structural-parts.json already on disk */
  hasStructuralParts?: boolean;
  nudgeIndex: number;
  maxNudges: number;
  likenessReasons?: string[];
  fixHints?: string[];
  /** Stub / ≤4 boxes — need full rewrite, not H/W tweaks. */
  blockoutWeak?: boolean;
  /** Blender CLI backend — write scripts/build_scene.py instead of factory */
  blender?: boolean;
  /** ≥2 elevation evidence photos */
  multiView?: boolean;
  /** Blender material: assets already on disk */
  assetPngCount?: number;
  /** Blender material: Image Texture hung on mesh */
  materialHungCount?: number;
  /** Blender CLI failure text (material/form spin) */
  cliError?: string;
  /** Pending stage for review phase */
  stageReviewPending?: string | null;
  /** Failed review issues / fix */
  stageReviewIssues?: string[];
  stageReviewFix?: string[];
}): string {
  const head = `[强制推进 ${params.phase} ${params.nudgeIndex}/${params.maxNudges}] case=${params.caseName}`;
  const noStall =
    "禁止 load_skill / list_skills / read / inspect / derive / 复述状态（skill 已在上下文则直接 write）。";
  const multiView = Boolean(params.multiView);
  if (params.blender) {
    const script = "scripts/build_scene.py";
    if (params.phase === "review-fix") {
      const st = params.stageReviewPending || "blockout";
      const sculpt =
        st === "structural"
          ? "structural-pass"
          : st === "form"
            ? "form-refinement"
            : st === "material"
              ? "material-pass"
              : "blockout";
      const issues = (params.stageReviewIssues || []).slice(0, 3);
      const fixes = (params.stageReviewFix || []).slice(0, 3);
      return [
        head,
        `【Blender·验收未过】${st} 已 fail。禁止再重复 review_img2blender_stage。`,
        noStall,
        `立刻唯一动作：write_img2blender_scene → ${script}（SCULPT_PASS='${sculpt}'；按 issues 改大错误）`,
        st === "blockout"
          ? "【体块刀法·硬】只改整体外包络 mass-* 的栋数与 W·D·H/进深；主退台/主凹/开口留给结构档；禁止 Boolean/DIFFERENCE/挖空/structural-* 命名。"
          : st === "structural"
            ? "【结构刀法·硬·折点控制】先声明 VOID_ORGANIZATION + VOID_PRIMITIVE。连续带=displace：对照参考列 knots→place_band_knots 只在拐点插环→push_band；禁止均匀 densify 堆直线段废点；禁止只动八角点、禁止局部 Boolean。Void先于Fitout。若【换原语】→整段重捏。"
            : "",
        st === "structural"
          ? "【写后验收锁】未升级换原语时用 old_string+new_string 一刀；若 requireRebuild/连续失败≥2 → 允许整段按声明原语重捏主空。若连续失败≥4（含细核硬拒次数）仍过不了：系统会 bestEffort 放行结构或再 review 一次兜底进造型（勿无限空转）。禁止跳材质。"
          : st === "form"
            ? "【写后验收锁】只用 old_string+new_string 纠正一刀；改完立刻复验。连续失败≥4：再 review 按最高相似度兜底放行进材质（口内 craft 未做仍硬拦）。禁止未过造型就写 material-pass。"
            : "【写后验收锁】只用 old_string+new_string 纠正一刀；改完必须立刻复验；禁止整文件重写，禁止未复验再叠写。",
        issues.length ? `issues:\n- ${issues.join("\n- ")}` : "",
        fixes.length ? `fix:\n- ${fixes.join("\n- ")}` : "",
        "改完等 CLI 成功后再 review_img2blender_stage。禁止只验收空转。",
      ]
        .filter(Boolean)
        .join("\n");
    }
    if (params.phase === "review") {
      const st = params.stageReviewPending || "blockout";
      return [
        head,
        `【Blender·阶段验收】硬门禁已过，待验收 ${st}（多角度粗验；单图须已还原推理背面）。硬过≠放行。`,
        noStall,
        `立刻唯一动作：review_img2blender_stage(case=${params.caseName}, stage=${st})`,
        "【写后验收锁】未验收禁止再 write；写后必须验收，错了只许一刀纠正再复验，禁止在错稿上叠改。",
        "系统会先拍 model-front/rear。",
        "pass → 才进下一档；fail → 按 issues/fix 小步 patch 后再验收（勿连续空 review）。",
        "禁止空 write 跳档；禁止只贴预览。",
      ].join("\n");
    }
    if (params.phase === "blockout") {
      const hints = (params.fixHints || []).slice(0, 3).join("\n- ");
      return [
        head,
        "【Blender】空场景 / 体块剪影未过（blender-blockout-likeness）。",
        noStall,
        `立刻唯一动作：write_img2blender_scene → ${script}（短骨架 <80 行；已有文件用 old_string/new_string patch，禁超长整文件）`,
        multiView
          ? "对照 renders/cmp-blockout.png + 全部证据图（front/rear/left/right）重写 mass-*；SCULPT_PASS='blockout'；EMPTY_SCENE=False。"
          : "对照 renders/cmp-blockout.png 左图重写 mass-*：主体个数 + 高宽比；SCULPT_PASS='blockout'；EMPTY_SCENE=False。",
        multiView
          ? ""
          : "【单图·硬】体块只推理背面整体外包络（同栋粗盒子）；主退台/主凹留给结构档；禁止只做正面、背面完全不像同一栋。",
        "【透视消解·硬】①同檐口 ②同排尺度接近 ③禁止 for 克隆 N 栋同尺寸孤立盒装远近。街景先还原连续/转角整体轮廓（可一体或贴边分段），同尺度是约束不是克隆模板。真退台留给结构（可标 STEP_HEIGHTS）；真细辅楼 STEP_FOOTPRINT；真相同园区 CLONE_ROW=True。",
        multiView
          ? "reference.png 只是对齐视口，不是唯一参考。写后自动 CLI + 剪影评分；不像不得进 structural。禁止跑 img2thingjs_cli / capture。"
          : "单图：锁主体个数；高度+平面都须透视消解；背面按推理还原。写后自动 CLI；禁止跑 img2thingjs_cli / capture。",
        hints
          ? `fixHints:\n- ${hints}`
          : multiView
            ? "结合多视角：主体个数、相对位置、各向进深；立面证据优先于透视近大远小。"
            : "单图：主体个数、同檐口、整体外包络；背面只要求同栋粗盒子，主退台/主凹留给结构。",
      ]
        .filter(Boolean)
        .join("\n");
    }
    if (params.phase === "structural") {
      return [
        head,
        multiView
          ? "【Blender·bpy】体块已过 → 结合多视角证据图做主空（先定策略再动手）。"
          : "【Blender·bpy】体块已过 → 先定主空策略，再正面按图 + 推理背面主开口。",
        noStall,
        "【主空策略·硬】脚本须声明 VOID_ORGANIZATION + VOID_PRIMITIVE；连续带→displace（place_band_knots 折点插环再推面，禁止均匀 densify）；局部洞→boolean；整层退台→mass_split；中庭→through_void。选错原语/废点密铺会空转。",
        params.hasStructuralParts
          ? "structural-parts 仅供参考 — 以各视角照片可见凹凸为准，不必照单全做。"
          : multiView
            ? "derive 可选；更推荐直接盯 front/rear/left/right 归纳主空组织。"
            : "derive 可选；单图以正面证据 + 推理背面为准归纳主空组织。",
        multiView
          ? ""
          : "【单图·硬】无背面照片也须按正面风格推理 rear 主开口；禁止 unseen rear stays solid / 只挖正面。",
        `立刻唯一动作：write_img2blender_scene → ${script}（短骨架 <80 行；已有文件用 old_string/new_string patch，禁超长整文件）`,
        multiView
          ? "SCULPT_PASS='structural-pass'。有凹才凹；按声明原语做主空；有 left/right 证据禁止写 unseen 留光墙。禁止跳 form/material。"
          : "SCULPT_PASS='structural-pass'。正面有凹才凹；背面按推理还原主开口；按声明原语塑形。禁止跳 form/material。",
      ]
        .filter(Boolean)
        .join("\n");
    }
    if (params.phase === "form") {
      return [
        head,
        "【Blender·bpy】结构已有开口 → 必须再对照 reference 做造型，禁止直接贴图交差。",
        noStall,
        multiView
          ? ""
          : "【单图·硬】环楼/檐口/阳台等细部须跟到背面；禁止正面戏台、背面光盒。",
        "【造型分批·硬】FORM_SUBSTAGE 分三批：fitout→ring→accent（可 FORM_ACCENT_SKIP=True）。禁止一次堆齐 dense 窗框。",
        "【Fitout 契约·硬】derive fitout-brief（含 glassPlacement）。surface=外皮/斜撑下可 flush；recess_lip 才内缩壳；幕墙禁深推进。结构已放行禁止打回。",
        `立刻唯一动作：write_img2blender_scene → ${script}（短骨架 <80 行；patch 优先）`,
        "SCULPT_PASS='form-refinement'。参考看得见的弧面门厅/玻璃厅/阳台/屋顶机房/出檐须几何做出；Solidify/Inset/curve 均可。Boolean 次数不算造型；禁 Image Texture；禁止跳 material。",
      ]
        .filter(Boolean)
        .join("\n");
    }
    if (params.phase === "material") {
      const assetsReady = (params.assetPngCount ?? 0) >= 2;
      const hung = params.materialHungCount ?? 0;
      const cliErr = String(params.cliError || "").trim();
      if (cliErr) {
        return [
          head,
          "【Blender·bpy】材质 CLI 失败（预览灰 = build 没跑通，不是没贴图文件）。",
          noStall,
          `CLI：${cliErr.slice(0, 220)}`,
          "立刻唯一动作：write_img2blender_scene → scripts/build_scene.py（old_string/new_string）。",
          "删掉重复的 material-pass 挂图段，只留一段；正确：geom_ops.load_image_mat(bpy, name, path, (0.45,0.45,0.48,1))。",
          "禁止 inspect.signature/**kwargs；禁止再叠一段挂图；禁止再写 paint。",
        ].join("\n");
      }
      if (assetsReady && hung < 1) {
        return [
          head,
          "【Blender·bpy】assets 已有贴图，但 mesh 未挂 Image Texture（hung=0）。",
          noStall,
          "立刻唯一动作：write_img2blender_scene → scripts/build_scene.py（old_string/new_string patch）。",
          "SCULPT_PASS='material-pass'；用 geom_ops.load_image_mat(bpy, name, path, rgba)（或 n.type=='BSDF_PRINCIPLED'）把 ./assets/*.png 挂到 mass-*。",
          "禁止 inspect.signature/**kwargs；禁止再写 paint_facade_free.py；禁止只改 SCULPT_PASS；禁止 nodes.get('Principled BSDF')。",
        ].join("\n");
      }
      if (assetsReady && hung >= 1) {
        return [
          head,
          "【Blender·bpy】贴图已挂，若仍 materialTodo：补分面贴图或 site-*，禁止重画 paint 空转。",
          noStall,
          `立刻 patch build_scene.py（SCULPT_PASS='material-pass'）。assetPng=${params.assetPngCount} hung=${hung}。`,
        ].join("\n");
      }
      return [
        head,
        "【Blender·bpy】造型已过；assets 仍空。",
        noStall,
        "立刻唯一动作：write_img2blender_scene → paint_facade_free.py（写后自动 python 落盘 assets/）。",
        multiView
          ? "paint 必须为 front/rear/left/right 各写 face== 分支；有侧向证据图时禁止 right/left 只铺灰格。出图后挂到 mass-*。"
          : "【单图·硬】paint 须含 front+rear（及 left/right）分支；背面按正面色系/风格推理绘制，禁止只画正面、背面中性灰。出图后挂到 mass-*。",
        "禁止 reference.png 直链。",
      ].join("\n");
    }
    return [
      head,
      noStall,
      "【Blender】主流程已齐。硬刷新 preview-glb；局改请关连跑。",
    ].join("\n");
  }
  // ThingJS stage-review (must be before floor fallback — review used to fall
  // through and spam「写 floor」, which is the OPC deadlock).
  if (params.phase === "review-fix") {
    const st = params.stageReviewPending || "blockout";
    const issues = (params.stageReviewIssues || []).slice(0, 3);
    const fixes = (params.stageReviewFix || []).slice(0, 3);
    const nextWrite =
      st === "structural"
        ? "SCULPT_PASS='structural-pass' 按清单建 mass/cue"
        : st === "form"
          ? "SCULPT_PASS='form-refinement' 建 facade-*"
          : st === "material"
            ? "paint→assets→挂 facade-*"
            : "SCULPT_PASS='blockout' 只调外包络 W·H·D（禁斜退台/floor）";
    return [
      head,
      `【ThingJS·验收未过】${st} 已 fail。禁止再空 review；禁止写 floor。`,
      noStall,
      `立刻唯一动作：write_img2thingjs_case_file → src/createThingModel.js（${nextWrite}）`,
      issues.length ? `issues:\n- ${issues.join("\n- ")}` : "",
      fixes.length ? `fix:\n- ${fixes.join("\n- ")}` : "",
      "改完立刻 review_img2thingjs_stage 复验。禁止追加 name:\"floor\"（地板仅材质过关后）。",
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (params.phase === "review") {
    const st = params.stageReviewPending || "blockout";
    return [
      head,
      `【ThingJS·阶段验收】硬门禁已过，待验收 ${st}（多角度 orbit：front/rear/top；单图须已还原推理背面）。硬过≠放行。`,
      noStall,
      `立刻唯一动作：review_img2thingjs_stage(case=${params.caseName}, stage=${st})`,
      "禁止 write createThingModel.js；禁止追加 name:\"floor\"；禁止 derive/inspect 空转。",
      "pass → 才进下一档（体块过→structural；结构过→form…）；fail → 按 issues 小改再复验。",
    ].join("\n");
  }
  if (params.phase === "blockout") {
    const infra = (params.likenessReasons || []).some((r) =>
      /评分脚本失败|IndentationError|CLI 失败|score_blockout_likeness/i.test(r),
    );
    if (infra) {
      return [
        head,
        "体块评分脚本曾失败（基础设施），不是几何空转。",
        noStall,
        "立刻唯一动作：capture_img2thingjs_preview(pass=blockout) 重新评分。",
        "若仍报评分脚本失败：停止改 factory，在回复里写明脚本错误；禁止 derive/structural。",
        "评分 ok 后再 write handoff → structural。",
      ].join("\n");
    }
    if (params.blockoutWeak) {
      return [
        head,
        "factory 仍是 stub/弱体块/与参考剪影不符/无法启动预览。不是微调阶段。",
        noStall,
        "立刻唯一动作：write_img2thingjs_case_file → src/createThingModel.js 整文件重写真粘土。",
        "硬格式：`export function createThingModel(app, options={})` + `export function frameThingModelCamera`（内必须 `cam.setProjectionType('Orthographic')`，禁只 lookAt）；根 `new THING.Object3D({parent,name})`；体块 `new THING.Box(...)` 真实多盒，禁止留下 stub:true / stub-ground-marker；`return root`。禁止 THING.Object / Entity / Group / THREE.* / app.create。",
        "对照附图/reference 的实际轮廓写盒子；不要套任何预设体块配方。",
        "一次 write 后立刻 capture_img2thingjs_preview(pass=blockout)；禁止跳 structural。",
      ].join("\n");
    }
    const hints = (params.fixHints || []).slice(0, 3).join("\n- ");
    const aspectBad = (params.likenessReasons || []).some((r) =>
      /aspectRatioDelta|高宽比/i.test(r),
    );
    return [
      head,
      "体块门禁未过。",
      noStall,
      aspectBad
        ? "高宽比偏离：对照 cmp 左参考右白模，按左图轮廓重写（勿沿用旧配方微调）。"
        : "按 fixHints / cmp 改几何（禁止只改 0.1）。",
      "立刻唯一动作：write_img2thingjs_case_file → src/createThingModel.js（SCULPT_PASS=blockout）。",
      hints ? `fixHints:\n- ${hints}` : "对照 cmp-blockout：让白模整体剪影贴近左图。",
      "一次 write 后立刻 capture_img2thingjs_preview(pass=blockout)；禁止跳 structural。",
    ].join("\n");
  }
  if (params.phase === "structural") {
    return [
      head,
      "体块门禁已过。",
      noStall,
      params.hasStructuralParts
        ? "reviews/structural-parts.json 已存在 — 禁止再调用 derive_img2thingjs_structural_parts（含 force）。"
        : "若无 reviews/structural-parts.json：本轮只允许一次 derive，完成后立刻 write factory。",
      params.hasHandoff
        ? "handoff 已存在。"
        : "若无 reviews/editor-handoff.json：可与 factory 同轮写入 handoff（massingFrozen:true, skipToPass:structural-pass, source:ai）；但不得只写 handoff 不写 factory。",
      "立刻唯一动作：write_img2thingjs_case_file → src/createThingModel.js",
      "SCULPT_PASS='structural-pass'；按【全部证据图】+ structural-parts 建 mass-*：该凹则凹、该凸则凸。",
      "多视角平等：有 [rear]/[left]/[right] 证据则该面必须按该图做，禁止只盯 captureView/正面。",
      "禁止：只 inset 交差；把参考里该凸的部位整段做成凹；只把 blockout-* 改名 mass-*；为过门禁空转加深 RECESS。",
      "一次 write createThingModel.js 后才允许 inspect。",
    ].join("\n");
  }
  if (params.phase === "form") {
    return [
      head,
      "结构门禁已过。",
      noStall,
      "立刻唯一动作：write_img2thingjs_case_file → src/createThingModel.js",
      "SCULPT_PASS='form-refinement'；按证据图为每个有图的立面建 facade-*-front/rear/left/right 薄板+纯色。",
      "有多视角证据时禁止只做正面；删 TODO form；禁 style.image；禁盖住凹进。",
      "一次 write 后才允许 inspect/capture。",
    ].join("\n");
  }
  if (params.phase === "material") {
    return [
      head,
      "造型门禁已过。",
      noStall,
      "材质三步缺一不可：① write paint_facade_free.py ② 跑 CLI 落盘 assets ③ write factory 按证据图分面挂 ./assets/*.png 到 facade-*，SCULPT_PASS='material-pass'。",
      "多视角平等：有 rear/left/right 证据则必须分面贴图，禁止四面共用一张正面图。",
      "若 assets 里已有 png：禁止再只跑 run_img2thingjs_cli；本回合唯一动作是 write factory 挂图。",
      "禁止 reference.png 直链 / data:URL；禁止只贴状态；禁止空转 inspect。",
    ].join("\n");
  }
  if (params.phase === "floor") {
    return [
      head,
      noStall,
      "材质已过。立刻 write 追加 name:\"floor\" 贴地薄板（主楼 W×D，厚≈0.2）；禁止重做结构/造型/贴图。",
    ].join("\n");
  }
  // Unknown phase — never default to floor (that caused OPC floor spam).
  return [
    head,
    noStall,
    "立刻按当前 Todo 推进：体块已过则 write structural-pass；待验收则 review_img2thingjs_stage。禁止写 floor（除非明确材质已过）。",
  ].join("\n");
}

/** @deprecated use getForcedAdvancePhase / buildForcedAdvanceNudge */
function isBlockoutClearedForStructural(inspect: {
  blockoutTodo?: boolean;
  blockoutWeak?: boolean;
  blockoutLikenessOk?: boolean;
  blockoutLikenessRequired?: boolean;
  needsStructuralWork?: boolean;
}): boolean {
  return getForcedAdvancePhase(inspect) === "structural";
}

function buildStructuralAdvanceNudge(params: {
  caseName: string;
  hasHandoff: boolean;
  nudgeIndex: number;
  maxNudges: number;
}): string {
  return buildForcedAdvanceNudge({
    ...params,
    phase: "structural",
  });
}

function isCaptureGateBlocked(text: string): boolean {
  // Only real gate failures — NOT continue bundle "forbidden" lines that mention captureOk=false as policy text.
  return (
    /"captureOk"\s*:\s*false/.test(text) ||
    /门禁失败:[^\n]*captureOk\s*=\s*false/i.test(text) ||
    /capture 未产出文件/i.test(text) ||
    /截图验收未过：captureOk=false/i.test(text) ||
    /capture 失败:/i.test(text)
  );
}

function isCaptureRelatedTool(name: string): boolean {
  return (
    name === "write_img2thingjs_case_file" ||
    name === "capture_img2thingjs_preview" ||
    name === "inspect_img2thingjs_factory"
  );
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error("已取消"), { name: "AbortError" }));
      return;
    }
    const timer = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error("已取消"), { name: "AbortError" }));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function llmErrorStatus(err: unknown): number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const o = err as {
    status?: number;
    statusCode?: number;
    status_code?: number;
  };
  return o.status ?? o.statusCode ?? o.status_code;
}

function llmErrorMessage(err: unknown): string {
  if (!err) return "";
  if (typeof err === "string") return err;
  if (typeof err !== "object") return String(err);
  const o = err as {
    message?: string;
    error?: { message?: string; code?: string; type?: string } | string;
    code?: string;
    type?: string;
    body?: unknown;
  };
  const parts: string[] = [];
  if (o.message) parts.push(o.message);
  if (typeof o.error === "string") parts.push(o.error);
  if (o.error && typeof o.error === "object") {
    if (o.error.message) parts.push(o.error.message);
    if (o.error.code) parts.push(String(o.error.code));
    if (o.error.type) parts.push(String(o.error.type));
  }
  if (o.code) parts.push(String(o.code));
  if (o.type) parts.push(String(o.type));
  if (typeof o.body === "string") parts.push(o.body);
  else if (o.body && typeof o.body === "object") {
    try {
      parts.push(JSON.stringify(o.body));
    } catch {
      /* ignore */
    }
  }
  return parts.filter(Boolean).join(" | ") || String(err);
}

function isOverloadOrCapacityError(err: unknown): boolean {
  const status = llmErrorStatus(err);
  if (
    status === 408 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    status === 529
  ) {
    return true;
  }
  const msg = llmErrorMessage(err);
  return /overloaded|try again later|temporarily unavailable|capacity|rate.?limit|too many requests|服务器.*(繁忙|过载|拥挤)|上游.*(繁忙|过载)|busy|high demand|premature close|ERR_STREAM_PREMATURE_CLOSE/i.test(
    msg,
  );
}

function formatLlmError(err: unknown): string {
  const status = llmErrorStatus(err);
  const msg = llmErrorMessage(err);
  if (isOverloadOrCapacityError(err)) {
    return `${msg || status || "上游过载"}（可点发送重试；运行时也会自动退避重试）`;
  }
  if (status === 403 || /403|blocked/i.test(msg)) {
    return [
      msg,
      "即使去掉 tools 仍 403：多半是网关/Cloudflare 拦截了 Node OpenAI SDK 请求头（Trae 用的是客户端栈，不完全相同）。",
      "请核对两边 API Key 是否逐字相同；或改用 token.uino.com 等未拦 Node 的渠道。",
    ].join(" ");
  }
  return msg;
}

function isToolsLikelyBlocked(err: unknown): boolean {
  // 过载/限流不是「禁止 tools」，必须走退避重试，不能降级成裸 HTTP 后直接放弃
  if (isOverloadOrCapacityError(err)) return false;
  const status = llmErrorStatus(err);
  const msg = llmErrorMessage(err);
  return (
    status === 403 ||
    /(?:^|[^a-z])blocked(?:[^a-z]|$)|does not support.*tool|tool_choice|function.?call/i.test(
      msg,
    )
  );
}

/** Trae/Cursor 常自动补 /v1；用户只填域名时 SDK 会打到站点 HTML 路径。 */
export function normalizeOpenAiBaseUrl(raw: string): string {
  let url = raw.trim().replace(/\/+$/, "");
  if (!url) return url;
  try {
    const u = new URL(url);
    const path = (u.pathname || "/").replace(/\/+$/, "") || "/";
    if (path === "/" || path === "") {
      u.pathname = "/v1";
      return u.toString().replace(/\/+$/, "");
    }
  } catch {
    if (!/\/v\d+(\/|$)/i.test(url) && !/\/api(\/|$)/i.test(url)) {
      return `${url}/v1`;
    }
  }
  return url;
}

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** 尽量抹掉 OpenAI Node SDK 的不锈钢指纹头，贴近 Trae/浏览器请求 */
function traeCompatHeaders(): Record<string, string | null> {
  return {
    "User-Agent": BROWSER_UA,
    "HTTP-Referer": "https://www.wintoken.dev",
    "X-Title": "TModel",
    "X-Stainless-Retry-Count": null,
    "X-Stainless-Timeout": null,
    "X-Stainless-Lang": null,
    "X-Stainless-Package-Version": null,
    "X-Stainless-OS": null,
    "X-Stainless-Arch": null,
    "X-Stainless-Runtime": null,
    "X-Stainless-Runtime-Version": null,
  };
}

type ChatMsg = {
  role: string;
  content: string | ContentPart[];
};

async function bareChatCompletions(opts: {
  baseURL: string;
  apiKey: string;
  model: string;
  messages: ChatMsg[];
  signal?: AbortSignal;
}): Promise<{ content: string; usage: AgentUsage | null }> {
  const base = opts.baseURL.replace(/\/+$/, "");
  const url = `${base}/chat/completions`;
  const res = await fetch(url, {
    method: "POST",
    signal: opts.signal,
    headers: {
      Authorization: `Bearer ${opts.apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": BROWSER_UA,
      "HTTP-Referer": "https://www.wintoken.dev",
      "X-Title": "TModel",
    },
    body: JSON.stringify({
      model: opts.model,
      messages: opts.messages,
      stream: false,
    }),
  });
  const text = await res.text();
  if (!res.ok) {
    throw Object.assign(new Error(`${res.status} ${text.slice(0, 300)}`), {
      status: res.status,
    });
  }
  let data: {
    choices?: Array<{ message?: { content?: string | null } }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
    };
  };
  try {
    data = JSON.parse(text) as typeof data;
  } catch {
    throw new Error(`上游返回非 JSON：${text.slice(0, 200)}`);
  }
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== "string") {
    throw new Error(`上游无 content：${text.slice(0, 200)}`);
  }
  return { content, usage: normalizeLlmUsage(data.usage) };
}

function normalizeLlmUsage(raw: unknown): AgentUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const prompt = Number(o.prompt_tokens ?? o.promptTokens ?? 0);
  const completion = Number(o.completion_tokens ?? o.completionTokens ?? 0);
  const totalRaw = Number(o.total_tokens ?? o.totalTokens ?? 0);
  const promptTokens = Number.isFinite(prompt) && prompt > 0 ? Math.round(prompt) : 0;
  const completionTokens =
    Number.isFinite(completion) && completion > 0 ? Math.round(completion) : 0;
  const totalTokens =
    Number.isFinite(totalRaw) && totalRaw > 0
      ? Math.round(totalRaw)
      : promptTokens + completionTokens;
  if (totalTokens <= 0) return null;
  return { promptTokens, completionTokens, totalTokens };
}

/** Rough fallback when provider omits usage (≈4 chars / token). */
function estimateTokensFromText(text: string): number {
  const s = String(text || "");
  if (!s) return 0;
  return Math.max(1, Math.ceil(s.length / 4));
}

function applyUsageToSession(
  session: { promptTokens?: number; completionTokens?: number; totalTokens?: number },
  usage: AgentUsage,
): void {
  session.promptTokens = (session.promptTokens || 0) + usage.promptTokens;
  session.completionTokens =
    (session.completionTokens || 0) + usage.completionTokens;
  session.totalTokens = (session.totalTokens || 0) + usage.totalTokens;
}

function isRetryableLlmError(err: unknown): boolean {
  if ((err as { name?: string })?.name === "AbortError") return false;
  if (isOverloadOrCapacityError(err)) return true;
  const status = llmErrorStatus(err);
  if (
    status === 408 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    status === 529
  ) {
    return true;
  }
  const msg = llmErrorMessage(err);
  return /temporarily unavailable|upstream|timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ECONNABORTED|ENOTFOUND|socket hang up|overloaded|rate.?limit|502|503|504|529|bad gateway|gateway time|try again later|premature close|ERR_STREAM_PREMATURE_CLOSE|EPIPE|fetch failed|network|connection (?:error|reset|refused|closed|aborted)|failed to fetch|UND_ERR|aborted(?! by user)|stopped making progress|consecutive whitespace|whitespace_bytes|tool arguments stopped|upstream_error/i.test(
    msg,
  );
}

/** Upstream aborts mid tool-arg stream when model pads with spaces (huge write payloads). */
function isToolArgStallError(err: unknown): boolean {
  const msg = llmErrorMessage(err);
  return /stopped making progress|consecutive whitespace|whitespace_bytes|tool arguments stopped/i.test(
    msg,
  );
}

const TOOL_ARG_STALL_NUDGE =
  "[系统·工具参数卡死] 上次 write 的 JSON 参数在流式输出时被上游掐断（连续空白）。" +
  "禁止再次整文件超长 content。" +
  "立刻改用：① 短骨架 write（build_scene.py <80 行）或 ② write_img2blender_scene 的 old_string+new_string 局部 patch。" +
  "禁止把完整长脚本塞进一次 tool call。";

function validateStreamingWriteArgs(
  toolName: string,
  rawArgs: string,
): string | null {
  if (
    toolName !== "write_img2blender_scene" &&
    toolName !== "write_img2thingjs_case_file"
  ) {
    return null;
  }
  const raw = String(rawArgs || "");
  if (!raw.trim()) {
    return (
      `工具 ${toolName} 参数为空（可能被上游掐断）。` +
      `请改用短 content 或 old_string/new_string patch，勿整文件超长写入。`
    );
  }
  try {
    JSON.parse(raw);
  } catch {
    return (
      `工具 ${toolName} 参数 JSON 不完整/损坏（常见于超长脚本流式卡死）。` +
      `不要重试同样的整文件 write。请 read 现有文件后用 old_string+new_string 小步 patch，或先写 <80 行骨架。`
    );
  }
  return null;
}

function retryDelayMs(baseMs: number, attempt: number, err?: unknown): number {
  const overload = err ? isOverloadOrCapacityError(err) : false;
  const start = overload ? Math.max(baseMs, 3000) : baseMs;
  const exp = start * Math.pow(2, Math.max(0, attempt - 1));
  const jitter = Math.floor(Math.random() * 400);
  return Math.min(overload ? 45_000 : 20_000, exp + jitter);
}

export class AgentRuntime {
  readonly skills: SkillRegistry;
  readonly sessions: SessionStore;
  private readonly defaultLlm: LlmConfig;
  private readonly workspaceDir: string;
  private readonly img2thingjsRoot?: string;
  private readonly img2thingjsEditorPort: number;
  private readonly maxToolRounds: number;
  private readonly maxLlmRetries: number;
  private readonly llmRetryBaseMs: number;
  private readonly tools: ToolDefinition[];
  private readonly toolMap: Map<string, ToolDefinition>;

  constructor(config: AgentConfig, dataDir: string) {
    this.skills = new SkillRegistry(config.skillsDir);
    this.sessions = new SessionStore(dataDir);
    this.defaultLlm = {
      apiKey: config.apiKey,
      baseURL: config.baseURL,
      model: config.model,
    };
    this.workspaceDir = config.workspaceDir;
    this.img2thingjsRoot = config.img2thingjsRoot;
    this.img2thingjsEditorPort = config.img2thingjsEditorPort ?? 8787;
    this.maxToolRounds = config.maxToolRounds ?? 200;
    this.maxLlmRetries = config.maxLlmRetries ?? 10;
    this.llmRetryBaseMs = config.llmRetryBaseMs ?? 1500;
    this.tools = config.img2thingjsRoot
      ? [
          ...builtinTools,
          ...img2thingjsTools,
          ...img2blenderTools,
          ...cad2blenderTools,
        ]
      : [...builtinTools];
    this.toolMap = new Map(this.tools.map((t) => [t.name, t]));
  }

  get img2Config() {
    return {
      root: this.img2thingjsRoot,
      editorPort: this.img2thingjsEditorPort,
    };
  }

  getDefaultLlm(): LlmConfig {
    return { ...this.defaultLlm };
  }

  private resolveLlm(override?: Partial<LlmConfig>): LlmConfig {
    const apiKey = (override?.apiKey ?? this.defaultLlm.apiKey ?? "").trim();
    const baseURL = normalizeOpenAiBaseUrl(
      override?.baseURL ??
        this.defaultLlm.baseURL ??
        "https://api.openai.com/v1",
    );
    const model = (
      override?.model ??
      this.defaultLlm.model ??
      "gpt-4o-mini"
    ).trim();
    if (!apiKey) {
      throw new Error("缺少 API Key，请在页面「模型配置」中填写");
    }
    if (!model) {
      throw new Error("缺少模型名，请在页面「模型配置」中填写");
    }
    return { apiKey, baseURL, model };
  }

  async *chat(params: {
    message: string;
    sessionId?: string;
    signal?: AbortSignal;
    llm?: Partial<LlmConfig>;
    images?: ChatImageInput[];
    /** 绑定到 img2thingjs case，预览可切换该 case 历史 */
    caseName?: string;
    /** Hard-isolated workspace owner (admin | test) */
    userId?: string;
    /**
     * 自动连跑开关（默认 true）。
     * false：即使消息含「继续」/[IMG2_CONTINUE]，也不 forceTools/催办整段 structural→form→material。
     */
    autoPipeline?: boolean;
  }): AsyncGenerator<AgentEvent> {
    let llm: LlmConfig;
    let client: OpenAI;
    try {
      llm = this.resolveLlm(params.llm);
      client = new OpenAI({
        apiKey: llm.apiKey,
        baseURL: llm.baseURL,
        defaultHeaders: traeCompatHeaders(),
      });
    } catch (err) {
      yield {
        type: "error",
        message: err instanceof Error ? err.message : String(err),
      };
      return;
    }

    const caseName = params.caseName?.trim() || "";
    const img2UserId = params.userId?.trim() || "";
    const sessionCaseKey =
      caseName && img2UserId ? `${img2UserId}/${caseName}` : caseName;
    let session = params.sessionId
      ? this.sessions.get(params.sessionId)
      : undefined;
    if (!session && sessionCaseKey) {
      session = this.sessions.ensureForCase(sessionCaseKey);
    }
    if (!session) {
      session = this.sessions.create(sessionCaseKey || null);
    } else if (sessionCaseKey && session.caseName !== sessionCaseKey) {
      this.sessions.bindCase(session.id, sessionCaseKey);
    }

    yield { type: "session", sessionId: session.id };

    // Heal broken tool pairs from a prior cancel before appending the new turn
    session.messages = repairToolCallPairs(session.messages);

    if (session.messages.length === 0) {
      session.messages.push({
        role: "system",
        content: buildSystemPrompt(
          this.skills.catalogPrompt(),
          this.img2thingjsRoot,
        ),
      });
    }

    const autoPipelineEnabled = params.autoPipeline !== false;
    const wantsContinue = isAutoPipelineMessage(params.message);
    const continueMode = autoPipelineEnabled && wantsContinue;
    const localPatchMode =
      !continueMode &&
      (isLocalPatchMessage(params.message) ||
        (!autoPipelineEnabled && wantsContinue));
    const continueCase = extractContinueCase(
      params.message,
      session.messages,
    );
    const continueCaseDir =
      continueCase && img2UserId && this.img2thingjsRoot
        ? caseDir(this.img2thingjsRoot, continueCase, img2UserId)
        : "";
    const cadContinue = Boolean(
      continueCaseDir &&
        (readProjectKindFromDir(continueCaseDir) === "cad" ||
          isCadCase(continueCaseDir)),
    );
    // CAD 案虽 backend=blender，但禁止走 img2blender 四阶段雕刻。
    const blenderContinue = Boolean(
      continueCaseDir &&
        !cadContinue &&
        readModelingBackendFromDir(continueCaseDir) === "blender",
    );

    // 建案时填写的提示词：ChatApp 开跑消息已自带 [IMG2_CONTINUE]，
    // 旧逻辑只在「无该标记」分支注入 → 实际连跑永远吃不到。这里统一附加。
    let userPromptBlock = "";
    try {
      const promptDir =
        continueCaseDir ||
        (caseName && img2UserId && this.img2thingjsRoot
          ? caseDir(this.img2thingjsRoot, caseName, img2UserId)
          : "");
      if (promptDir) {
        const { formatUserModelingPromptForAgent } = await import(
          "../img2thingjs/userPrompt"
        );
        userPromptBlock = formatUserModelingPromptForAgent(promptDir);
      }
    } catch {
      userPromptBlock = "";
    }
    // 前置而非后置：连跑强制推进很长，后置提示词会被「立刻写 material-pass」淹没。
    const withUserModelingPrompt = (text: string): string => {
      if (!userPromptBlock) return text;
      if (text.includes("【用户建模提示词】")) return text;
      return `${userPromptBlock}\n\n${text}`;
    };

    // Auto-attach case reference images on continue so vision can derive parts.
    let images = params.images ? [...params.images] : [];
    if (
      continueMode &&
      continueCase &&
      img2UserId &&
      this.img2thingjsRoot &&
      images.length === 0
    ) {
      try {
        const refImgs = loadCaseReferenceImages(
          caseDir(this.img2thingjsRoot, continueCase, img2UserId),
          4,
        );
        // Keep viewpoint labels ([front]/[rear]/…) — do not strip to url-only.
        images = shrinkChatImagesForLlm(
          refImgs.map((im) => ({ url: im.url, name: im.name })),
          4,
        );
      } catch {
        /* ignore */
      }
    }

    if (
      continueMode &&
      !params.message.includes("[IMG2_CONTINUE]") &&
      continueCase
    ) {
      const viewList = images
        .map((im, i) => `${i + 1}. ${im.name || "evidence"}`)
        .join("；");
      let blockoutAttach = "";
      try {
        if (this.img2thingjsRoot && img2UserId && continueCase) {
          blockoutAttach = blockoutStrategyCopy(
            caseDir(this.img2thingjsRoot, continueCase, img2UserId),
          ).attachNote;
        }
      } catch {
        blockoutAttach = "";
      }
      session.messages.push({
        role: "user",
        content: buildUserContent(
          withUserModelingPrompt(
            [
              `[IMG2_CONTINUE] case=${continueCase}`,
              cadContinue
                ? "用户说继续：【cad2blender】Analyze→Model→Verify。load_skill(cad2blender) → run_cad2blender_pipeline → derive_cad_semantics（深读图→cad-analysis 结论+建模方案，必须先用中文汇报）→ 再 continue_cad2blender_case。禁止未分析就挤盒子、禁止 img2blender。"
                : blenderContinue
                  ? "用户说继续：【img2blender】四阶段连跑。先 load_skill(img2blender)，再用 continue_img2blender_case / write_img2blender_scene。"
                  : "用户说继续：请自动连跑剩余 pass（structural→form→material），不要再问是否确认。",
              cadContinue
                ? "尺寸听 CAD；方案听 LLM 的 cad-analysis.modelingPlan；交付按方案的 mass-floor 叠层，不是室内隔墙森林。"
                : blenderContinue
                  ? "禁止 createThingModel.js / capture_img2thingjs_preview；体块/结构用直角盒+Boolean，禁止 mass 全局 Bevel。"
                  : "",
              cadContinue
                ? images.length
                  ? `已附带 ${images.length} 张图。若无 clusters：run；若无 cad-analysis：derive_cad_semantics 并汇报结论；有方案后再 continue。`
                  : "若无 clusters：run；若无 cad-analysis：derive_cad_semantics（汇报结论+方案）；再 continue → inspect。"
                : images.length
                  ? `已附带 ${images.length} 张证据图（${viewList}）。${blockoutAttach || "结合附图还原。"}若无 reviews/structural-parts.json，先 ${blenderContinue ? "derive_img2blender_parts" : "derive_img2thingjs_structural_parts"}。`
                  : `若无 reviews/structural-parts.json，先 ${blenderContinue ? "derive_img2blender_parts" : "derive_img2thingjs_structural_parts"}。`,
            ]
              .filter(Boolean)
              .join("\n"),
          ),
          images,
          { maxImages: 4 },
        ),
      });
    } else if (!autoPipelineEnabled && wantsContinue) {
      const c =
        continueCase ||
        caseName ||
        extractContinueCase(params.message, session.messages);
      session.messages.push({
        role: "user",
        content: buildUserContent(
          withUserModelingPrompt(
            [
              autoPipelineOffInstruction(c),
              "",
              "用户原请求：",
              params.message.replace(/\[IMG2_CONTINUE\][^\n]*/g, "").trim() ||
                "请推进当前未完成档（仅最小改动，禁止整段配方）。",
            ].join("\n"),
          ),
          images,
        ),
      });
    } else if (localPatchMode) {
      const patchCase =
        continueCase ||
        caseName ||
        extractContinueCase(params.message, session.messages);
      session.messages.push({
        role: "user",
        content: buildUserContent(
          withUserModelingPrompt(
            `${localPatchInstruction(patchCase)}\n\n用户原话：\n${params.message}`,
          ),
          images,
        ),
      });
    } else {
      const body = autoPipelineEnabled
        ? params.message
        : `${autoPipelineOffInstruction(continueCase || caseName || null)}\n\n${params.message}`;
      session.messages.push({
        role: "user",
        content: buildUserContent(withUserModelingPrompt(body), images),
      });
    }

    const autoPipelineAllowed = autoPipelineEnabled && !localPatchMode;

    let nudgeCount = 0;
    let captureBlockHits = 0;
    let stallHits = 0;
    let phaseAdvanceNudges = 0;
    const maxPhaseAdvanceNudges = 6;
    let lastForcedPhase: string | null = null;
    let lastStatusFingerprint = "";
    let lastFactoryMtime = 0;
    /** Blender: inject unstick once per stuck fingerprint before hard-stop. */
    let unstickInjected = false;
    /** Last injected unstick fingerprint — allow re-entry when stuck class changes. */
    let lastUnstickFingerprint = "";
    /**
     * After nudge/phase budget exhaustion: one forced repair round
     * (mechanical strip Cycles + unstick) instead of immediate hard-stop.
     */
    let repairRoundUsed = false;
    const loadedSkills = new Set<string>();
    // Prior turns may already have loaded img2thingjs / img2blender.
    for (const m of session.messages) {
      if (m.role !== "tool") continue;
      const t = contentText(m.content);
      const skillHit = t.match(/# Skill:\s*([a-zA-Z0-9._-]+)/i);
      if (skillHit?.[1]) loadedSkills.add(skillHit[1].toLowerCase());
    }
    if (continueCase && this.img2thingjsRoot) {
      try {
        const dir = caseDir(this.img2thingjsRoot, continueCase, img2UserId);
        const isBlender = blenderContinue;
        const fp = isBlender
          ? path.join(dir, "scripts", "build_scene.py")
          : path.join(dir, "src", "createThingModel.js");
        if (fs.existsSync(fp)) lastFactoryMtime = fs.statSync(fp).mtimeMs;
      } catch {
        /* ignore */
      }
    }

    try {
      for (let round = 0; round < this.maxToolRounds; round++) {
        if (params.signal?.aborted) {
          session.messages = repairToolCallPairs(
            session.messages,
            "工具调用已取消",
          );
          this.sessions.save(session);
          yield { type: "error", message: "已取消" };
          return;
        }

        // CAD 案：用 cad 门禁，禁止落回 ThingJS/Blender 四阶段 incomplete。
        if (
          cadContinue &&
          continueMode &&
          continueCaseDir &&
          continueCase &&
          img2UserId
        ) {
          const cadNow = inspectCadCase(continueCaseDir);
          if (cadNow.ok) {
            yield {
              type: "status",
              message: `CAD P1 完成：单户 ${cadNow.selectedClusterId || ""}，exports/model.glb 已就绪`,
            };
            this.sessions.save(session);
            yield { type: "done", sessionId: session.id };
            return;
          }
        }

        const inspectNow =
          continueMode &&
          continueCase &&
          img2UserId &&
          this.img2thingjsRoot &&
          !cadContinue
            ? blenderContinue
              ? (inspectBlenderCase({
                  caseDir: caseDir(
                    this.img2thingjsRoot,
                    continueCase,
                    img2UserId,
                  ),
                  userId: img2UserId,
                  caseName: continueCase,
                }) as unknown as ReturnType<typeof inspectFactory>)
              : inspectFactory(
                  this.img2thingjsRoot,
                  continueCase,
                  img2UserId,
                  this.img2thingjsEditorPort,
                )
            : null;
        const incomplete = cadContinue
          ? true // CAD 未 ok 时在上方 early-return；此处仅驱动工具轮
          : inspectNow
            ? pipelineIncomplete(inspectNow)
            : continueMode;
        const forceWritePhase =
          !cadContinue && inspectNow != null
            ? getForcedAdvancePhase(inspectNow)
            : null;

        // Blockout vision refresh: tool rounds used to strip images (only last 2 msgs kept).
        // If no recent multimodal user turn remains, re-attach cmp/reference before LLM.
        if (
          continueMode &&
          continueCase &&
          img2UserId &&
          this.img2thingjsRoot &&
          forceWritePhase === "blockout"
        ) {
          const recent = session.messages.slice(-10);
          const hasVision = recent.some(
            (m) =>
              m.role === "user" &&
              Array.isArray(m.content) &&
              m.content.some((p) => p.type === "image_url"),
          );
          if (!hasVision) {
            const vision = loadBlockoutVisionImages(
              this.img2thingjsRoot,
              continueCase,
              img2UserId,
            );
            if (vision.length) {
              session.messages.push({
                role: "user",
                content: buildUserContent(
                  blenderContinue
                    ? "[视觉刷新] 已重新附上 cmp/reference。请看图改 scripts/build_scene.py 剪影（SCULPT_PASS=blockout）；禁止写 createThingModel.js；禁止声称没图。"
                    : "[视觉刷新] 已重新附上 cmp/reference。请看图改 createThingModel.js 剪影；工具返回的路径≠你已看见附图。禁止声称没图。",
                  vision,
                ),
              });
            }
          }
        }

        // Don't force tools when already blocked on Playwright — that causes
        // "End End Finished…" degeneration under tool_choice=required.
        const forceTools =
          continueMode &&
          incomplete &&
          round < 20 &&
          captureBlockHits < 2 &&
          this.tools.length > 0;

        let assistantText = "";
        const toolCalls = new Map<
          number,
          { id: string; name: string; arguments: string }
        >();

        const maxAttempts = this.maxLlmRetries + 1;
        let lastErr: unknown;
        let completed = false;
        /** 0=带 tools 流式; 1=无 tools 流式; 2=裸 fetch 非流式(Trae 形态) */
        let requestMode = 0;
        let roundUsage: AgentUsage | null = null;

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          if (params.signal?.aborted) {
            session.messages = repairToolCallPairs(
              session.messages,
              "工具调用已取消",
            );
            this.sessions.save(session);
            yield { type: "error", message: "已取消" };
            return;
          }

          assistantText = "";
          toolCalls.clear();
          roundUsage = null;
          let emitted = false;

          try {
            if (requestMode >= 2) {
              const userOnly = sanitizeMessagesForLlm(
                session.messages.filter(
                  (m) => m.role === "user" || m.role === "assistant",
                ),
              )
                .map((m) => ({
                  role: m.role,
                  content: m.content,
                }))
                .slice(-6);
              const bare = await bareChatCompletions({
                baseURL: llm.baseURL!,
                apiKey: llm.apiKey,
                model: llm.model,
                messages: userOnly.length
                  ? userOnly
                  : [
                      {
                        role: "user",
                        content: buildUserContent(
                          params.message,
                          params.images,
                        ),
                      },
                    ],
                signal: params.signal,
              });
              assistantText = bare.content;
              emitted = true;
              yield { type: "text_delta", text: bare.content };
              roundUsage = bare.usage;
              completed = true;
              break;
            }

            const toolsForLlm = cadContinue
              ? this.tools.filter(
                  (t) =>
                    /^(load_skill|list_skills|inspect_cad2blender_case|run_cad2blender_pipeline|derive_cad_semantics|continue_cad2blender_case)$/.test(
                      t.name,
                    ),
                )
              : blenderContinue
                ? this.tools.filter(
                    (t) =>
                      !THINGJS_ONLY_TOOL_NAMES.has(t.name) ||
                      IMG2_BLENDER_TOOL_NAMES.has(t.name),
                  )
                : this.tools.filter(
                    (t) => !IMG2_BLENDER_TOOL_NAMES.has(t.name),
                  );

            const stream = await client.chat.completions.create(
              {
                model: llm.model,
                messages: sanitizeMessagesForLlm(
                  session.messages,
                ) as OpenAI.Chat.ChatCompletionMessageParam[],
                stream: true,
                stream_options: { include_usage: true },
                ...(requestMode === 0
                  ? {
                      tools: toolsToOpenAI(toolsForLlm),
                      ...(forceTools
                        ? { tool_choice: "required" as const }
                        : {}),
                    }
                  : {}),
              },
              { signal: params.signal },
            );

            for await (const chunk of stream) {
              const usage = normalizeLlmUsage(
                (chunk as { usage?: unknown }).usage,
              );
              if (usage) roundUsage = usage;
              const delta = chunk.choices[0]?.delta;
              if (!delta) continue;

              if (delta.content) {
                assistantText += delta.content;
                emitted = true;
                yield { type: "text_delta", text: delta.content };
              }

              if (delta.tool_calls) {
                emitted = true;
                for (const part of delta.tool_calls) {
                  const idx = part.index;
                  const existing = toolCalls.get(idx) ?? {
                    id: "",
                    name: "",
                    arguments: "",
                  };
                  if (part.id) existing.id = part.id;
                  if (part.function?.name) existing.name += part.function.name;
                  if (part.function?.arguments) {
                    existing.arguments += part.function.arguments;
                  }
                  toolCalls.set(idx, existing);
                }
              }
            }

            completed = true;
            break;
          } catch (err) {
            lastErr = err;
            if (!emitted && isToolsLikelyBlocked(err) && requestMode < 2) {
              requestMode += 1;
              yield {
                type: "status",
                message:
                  requestMode === 1
                    ? "上游拒绝了带 tools 的请求，已按纯对话重试…"
                    : "SDK 请求仍被拦截，改用 Trae 同款裸 HTTP（无 tools / 非流式）重试…",
              };
              attempt -= 1;
              continue;
            }
            // 仅当已有可见文本或完整 tool_calls 时跳过重试，避免空 delta 误判
            const hasUsefulOutput =
              assistantText.trim().length > 0 || toolCalls.size > 0;
            const retryable = isRetryableLlmError(err);
            if (
              (hasUsefulOutput && !isOverloadOrCapacityError(err)) ||
              !retryable ||
              attempt >= maxAttempts ||
              params.signal?.aborted
            ) {
              if (!retryable) {
                yield {
                  type: "status",
                  message: `错误不可自动重试：${llmErrorMessage(err).slice(0, 240)}`,
                };
              } else if (attempt >= maxAttempts) {
                yield {
                  type: "status",
                  message: `已达最大重试次数（${this.maxLlmRetries}）`,
                };
              }
              throw err;
            }
            const wait = retryDelayMs(this.llmRetryBaseMs, attempt, err);
            const reason = llmErrorMessage(err);
            if (isToolArgStallError(err)) {
              yield {
                type: "status",
                message: `工具参数流式卡死（连续空白），${wait}ms 后改用短写/patch 重试（${attempt}/${this.maxLlmRetries}）`,
              };
              const last = session.messages[session.messages.length - 1];
              const lastText = contentText(last?.content);
              if (!lastText.includes("[系统·工具参数卡死]")) {
                session.messages.push({
                  role: "user",
                  content: TOOL_ARG_STALL_NUDGE,
                });
              }
            } else {
              yield {
                type: "status",
                message: `上游暂时不可用，${wait}ms 后重试（${attempt}/${this.maxLlmRetries}）：${reason.slice(0, 200)}`,
              };
            }
            // 过载/卡死时清掉半截输出，下一轮干净重试
            assistantText = "";
            toolCalls.clear();
            roundUsage = null;
            await sleep(wait, params.signal);
          }
        }

        if (!completed) {
          throw lastErr instanceof Error
            ? lastErr
            : new Error(String(lastErr || "LLM 请求失败"));
        }

        const calls: ToolCall[] = [...toolCalls.values()]
          .filter((c) => c.id && c.name)
          .map((c) => ({
            id: c.id,
            type: "function" as const,
            function: { name: c.name, arguments: c.arguments },
          }));

        if (!roundUsage) {
          const promptEst = estimateTokensFromText(
            session.messages
              .slice(-8)
              .map((m) => contentText(m.content))
              .join("\n"),
          );
          const completionEst = estimateTokensFromText(
            assistantText +
              calls.map((c) => c.function.arguments || "").join(""),
          );
          if (promptEst + completionEst > 0) {
            roundUsage = {
              promptTokens: promptEst,
              completionTokens: completionEst,
              totalTokens: promptEst + completionEst,
            };
          }
        }
        if (roundUsage) {
          applyUsageToSession(session, roundUsage);
          yield { type: "usage", usage: roundUsage };
        }

        const assistantMessage: ChatMessage = {
          role: "assistant",
          content: assistantText,
        };
        if (calls.length > 0) {
          assistantMessage.tool_calls = calls;
        }
        session.messages.push(assistantMessage);

        // Stall / force-advance（图生）。CAD 跳过：缺源在工具前硬停；管线结果在工具执行后判定。
        if (continueMode && incomplete && cadContinue && continueCaseDir) {
          const hasCadSource =
            fs.existsSync(path.join(continueCaseDir, "cad", "source.dxf")) ||
            fs.existsSync(path.join(continueCaseDir, "cad", "source.dwg")) ||
            (fs.existsSync(path.join(continueCaseDir, "cad")) &&
              fs
                .readdirSync(path.join(continueCaseDir, "cad"))
                .some((f) => /\.(dxf|dwg)$/i.test(f)));
          if (!hasCadSource) {
            yield {
              type: "error",
              message:
                `CAD 源文件缺失（解析到 case=${continueCase || "?"}，目录 ${continueCaseDir}/cad 无 .dxf/.dwg）。` +
                "若项目名含中文请硬刷新后再点继续；或重新建案并上传 DXF/DWG，不要走图生 blockout。",
            };
            this.sessions.save(session);
            yield { type: "done", sessionId: session.id };
            return;
          }
          // 有源文件：放行工具执行，不做 blockout 强制推进。
        } else if (continueMode && incomplete) {
          const fp = statusFingerprint(assistantText);
          const wroteFactory = calls.some((c) => {
            if (c.function.name === "write_img2blender_scene") {
              // Default path is build_scene.py even when path omitted from args.
              return true;
            }
            if (c.function.name !== "write_img2thingjs_case_file") return false;
            const args = c.function.arguments || "";
            return blenderContinue
              ? /build_scene\.py|geom_ops\.py/i.test(args)
              : /createThingModel\.js/i.test(args);
          });
          const wrotePaint = calls.some((c) => {
            const args = c.function.arguments || "";
            if (!/paint_facade_free\.py/i.test(args)) return false;
            return (
              c.function.name === "write_img2blender_scene" ||
              c.function.name === "write_img2thingjs_case_file"
            );
          });
          const wroteFormFacades = calls.some((c) => {
            const args = c.function.arguments || "";
            if (c.function.name === "write_img2blender_scene") {
              // Real form deepen: Solidify / wrap / mullions / perimeter — not soft mass Bevel alone.
              return (
                /facade-/i.test(args) ||
                /SOLIDIFY|solidify|inset_faces/i.test(args) ||
                /SIDES\s*=|for\s+[^\n]{0,40}in\s*SIDES|wrap_around|ring_level|perimeter|mullion|transom|form-refinement/i.test(
                  args,
                ) ||
                /detail-(?:rail|rafter|colonnade|eave|fin|mullion|panel|bracket)/i.test(
                  args,
                ) ||
                (/BOOLEAN|boolean_difference|DIFFERENCE/i.test(args) &&
                  /window|窗|reveal|recess|curtain|shop/i.test(args))
              );
            }
            if (c.function.name !== "write_img2thingjs_case_file") return false;
            return (
              (blenderContinue
                ? /build_scene\.py/i.test(args)
                : /createThingModel\.js/i.test(args)) && /facade-/i.test(args)
            );
          });
          const wroteFloor = calls.some(
            (c) =>
              c.function.name === "write_img2thingjs_case_file" &&
              (blenderContinue
                ? /build_scene\.py/i.test(c.function.arguments || "")
                : /createThingModel\.js/i.test(c.function.arguments || "")) &&
              /name\s*:\s*['"]floor['"]|\"floor\"/i.test(
                c.function.arguments || "",
              ),
          );
          const productive = calls.some((c) =>
            /^(write_img2blender_scene|write_img2thingjs_case_file|run_img2blender_build|capture_img2thingjs_preview|derive_img2blender_parts|derive_img2thingjs_structural_parts|run_img2thingjs_cli|review_img2blender_stage|review_img2thingjs_stage|unstick_img2blender_case|unstick_img2thingjs_case)$/.test(
              c.function.name,
            ),
          );
          const didStageReview = calls.some(
            (c) =>
              c.function.name === "review_img2blender_stage" ||
              c.function.name === "review_img2thingjs_stage",
          );
          const didUnstick = calls.some(
            (c) =>
              c.function.name === "unstick_img2blender_case" ||
              c.function.name === "unstick_img2thingjs_case",
          );
          if (didUnstick) {
            unstickInjected = true;
            stallHits = 0;
            phaseAdvanceNudges = 0;
            nudgeCount = 0;
            lastStatusFingerprint = "";
          }
          let factoryAdvanced = wroteFactory;
          if (continueCase && this.img2thingjsRoot) {
            try {
              const factoryPath = blenderContinue
                ? path.join(
                    caseDir(this.img2thingjsRoot, continueCase, img2UserId),
                    "scripts",
                    "build_scene.py",
                  )
                : path.join(
                    caseDir(this.img2thingjsRoot, continueCase, img2UserId),
                    "src",
                    "createThingModel.js",
                  );
              if (fs.existsSync(factoryPath)) {
                const mt = fs.statSync(factoryPath).mtimeMs;
                if (mt > lastFactoryMtime + 5) {
                  factoryAdvanced = true;
                  lastFactoryMtime = mt;
                }
              }
            } catch {
              /* ignore */
            }
          }

          const stallInspect =
            continueCase && this.img2thingjsRoot && img2UserId
              ? blenderContinue
                ? (inspectBlenderCase({
                    caseDir: caseDir(
                      this.img2thingjsRoot,
                      continueCase,
                      img2UserId,
                    ),
                    userId: img2UserId,
                    caseName: continueCase,
                  }) as unknown as ReturnType<typeof inspectFactory>)
                : inspectFactory(
                    this.img2thingjsRoot,
                    continueCase,
                    img2UserId,
                    this.img2thingjsEditorPort,
                  )
              : null;
          const forcedPhase =
            stallInspect != null ? getForcedAdvancePhase(stallInspect) : null;

          if (forcedPhase !== lastForcedPhase) {
            phaseAdvanceNudges = 0;
            lastForcedPhase = forcedPhase;
          }

          // Phase-specific: noop factory rewrites must NOT reset the force counter.
          const wroteBlockoutCapture = calls.some(
            (c) =>
              c.function.name === "capture_img2thingjs_preview" &&
              /["']pass["']\s*:\s*["']blockout["']|"pass"\s*:\s*"blockout"/i.test(
                c.function.arguments || "",
              ),
          );
          // Blender form often writes mullion/perimeter without "facade-*" tokens;
          // disk mtime advance must reset the nudge counter or we false-stop at 6.
          const formAdvanced =
            wroteFormFacades || (blenderContinue && factoryAdvanced);
          const advancedThisTurn =
            forcedPhase === "blockout"
              ? wroteFactory || wroteBlockoutCapture
              : forcedPhase === "review"
                ? didStageReview
                : forcedPhase === "review-fix"
                  ? wroteFactory || factoryAdvanced
                  : forcedPhase === "form"
                    ? formAdvanced
                    : forcedPhase === "material"
                      ? wrotePaint ||
                        (wroteFactory &&
                          /style\.image|assets\//i.test(
                            calls
                              .map((c) => c.function.arguments || "")
                              .join("\n"),
                          ))
                      : forcedPhase === "floor"
                        ? wroteFloor
                        : forcedPhase === "structural"
                          ? wroteFactory
                          : factoryAdvanced || (productive && wroteFactory);

          if (advancedThisTurn) {
            stallHits = 0;
            phaseAdvanceNudges = 0;
            lastStatusFingerprint = "";
          } else if (
            forcedPhase &&
            !(
              (forcedPhase === "blockout" &&
                (wroteFactory || wroteBlockoutCapture)) ||
              (forcedPhase === "review" && didStageReview) ||
              (forcedPhase === "review-fix" &&
                (wroteFactory || factoryAdvanced)) ||
              (forcedPhase === "form" && formAdvanced) ||
              (forcedPhase === "material" &&
                (wrotePaint ||
                  (wroteFactory &&
                    /style\.image|assets\//i.test(
                      calls
                        .map((c) => c.function.arguments || "")
                        .join("\n"),
                    )))) ||
              (forcedPhase === "floor" && wroteFloor) ||
              (forcedPhase === "structural" && wroteFactory)
            ) &&
            continueCase &&
            img2UserId
          ) {
            stallHits = 0;
            phaseAdvanceNudges += 1;
            const handoffPath = path.join(
              caseDir(this.img2thingjsRoot!, continueCase, img2UserId),
              "reviews",
              "editor-handoff.json",
            );
            const partsPath = path.join(
              caseDir(this.img2thingjsRoot!, continueCase, img2UserId),
              "reviews",
              "structural-parts.json",
            );
            // Early unstick: CLI timeout / material hung spin — don't wait for nudge budget.
            // Re-enter when stuck class changes (e.g. structural unstick → later material CLI fail).
            if (
              blenderContinue &&
              this.img2thingjsRoot &&
              phaseAdvanceNudges >= 2
            ) {
              const uDirEarly = caseDir(
                this.img2thingjsRoot,
                continueCase,
                img2UserId,
              );
              const biEarly = inspectBlenderCase({
                caseDir: uDirEarly,
                userId: img2UserId,
                caseName: continueCase,
              });
              if (
                shouldEarlyUnstick({
                  inspect: biEarly,
                  caseDir: uDirEarly,
                  phaseAdvanceNudges,
                })
              ) {
                const cliEarly = readBlenderCliStatus(uDirEarly);
                const uFpEarly = computeUnstickFingerprint({
                  hint: biEarly.hint,
                  nextPass: biEarly.nextPass,
                  scriptMtimeMs: lastFactoryMtime,
                  materialHungCount: biEarly.materialHungCount,
                  assetPngCount: biEarly.assetPngCount,
                  cliOk: cliEarly.ok,
                  cliError: cliEarly.error,
                });
                if (
                  uFpEarly !== lastUnstickFingerprint &&
                  shouldAllowAnotherUnstick({
                    caseDir: uDirEarly,
                    fingerprint: uFpEarly,
                    nextPass: biEarly.nextPass,
                    cliOk: cliEarly.ok,
                  })
                ) {
                  const diagnosis = diagnoseUnstick({
                    caseName: continueCase,
                    caseDir: uDirEarly,
                    inspect: biEarly,
                    recentFingerprint: uFpEarly,
                  });
                  if (diagnosis.autoPatched) {
                    try {
                      await afterBlenderScriptWrite({
                        caseDir: uDirEarly,
                        userId: img2UserId,
                        caseName: continueCase,
                      });
                    } catch {
                      /* build best-effort; nudge still carries plan */
                    }
                  }
                  unstickInjected = true;
                  lastUnstickFingerprint = diagnosis.fingerprint || uFpEarly;
                  phaseAdvanceNudges = Math.min(phaseAdvanceNudges, 2);
                  stallHits = 0;
                  lastStatusFingerprint = "";
                  session.messages.push({
                    role: "user",
                    content: buildUnstickNudge(diagnosis),
                  });
                  yield {
                    type: "status",
                    message: diagnosis.autoPatched
                      ? `死循环排障(早介入·机械修补) ${diagnosis.rootCause}`
                      : `死循环排障(早介入) ${diagnosis.rootCause}（已注入 fixPlan）`,
                  };
                  continue;
                }
              }
            }
            if (phaseAdvanceNudges > maxPhaseAdvanceNudges) {
              const infraFail = (
                (stallInspect as { blockoutLikenessReasons?: string[] })
                  ?.blockoutLikenessReasons || []
              ).some((r) =>
                /评分脚本失败|IndentationError|CLI 失败|score_blockout_likeness/i.test(
                  r,
                ),
              );
              if (!infraFail && blenderContinue && this.img2thingjsRoot) {
                const uDir = caseDir(
                  this.img2thingjsRoot,
                  continueCase,
                  img2UserId,
                );
                const bi = inspectBlenderCase({
                  caseDir: uDir,
                  userId: img2UserId,
                  caseName: continueCase,
                });
                const cliLate = readBlenderCliStatus(uDir);
                const uFp = computeUnstickFingerprint({
                  hint: bi.hint,
                  nextPass: bi.nextPass,
                  scriptMtimeMs: lastFactoryMtime,
                  materialHungCount: bi.materialHungCount,
                  assetPngCount: bi.assetPngCount,
                  cliOk: cliLate.ok,
                  cliError: cliLate.error,
                });
                // Prefer fingerprint-gated unstick; if blocked, still allow one repair round.
                const allowUnstick =
                  uFp !== lastUnstickFingerprint &&
                  shouldAllowAnotherUnstick({
                    caseDir: uDir,
                    fingerprint: uFp,
                    nextPass: bi.nextPass,
                    cliOk: cliLate.ok,
                  });
                if (allowUnstick || !repairRoundUsed) {
                  const diagnosis = diagnoseUnstick({
                    caseName: continueCase,
                    caseDir: uDir,
                    inspect: bi,
                    recentFingerprint: uFp,
                  });
                  if (diagnosis.autoPatched) {
                    try {
                      await afterBlenderScriptWrite({
                        caseDir: uDir,
                        userId: img2UserId,
                        caseName: continueCase,
                      });
                    } catch {
                      /* ignore */
                    }
                  }
                  const asRepair = !allowUnstick;
                  if (asRepair) repairRoundUsed = true;
                  unstickInjected = true;
                  lastUnstickFingerprint = diagnosis.fingerprint || uFp;
                  phaseAdvanceNudges = 0;
                  stallHits = 0;
                  lastStatusFingerprint = "";
                  session.messages.push({
                    role: "user",
                    content: buildUnstickNudge(diagnosis, {
                      repairRound: asRepair,
                    }),
                  });
                  yield {
                    type: "status",
                    message: asRepair
                      ? diagnosis.autoPatched
                        ? `维修轮：机械修补 ${diagnosis.rootCause}（强制推进耗尽）`
                        : `维修轮：已注入排障 ${diagnosis.rootCause}（强制推进耗尽）`
                      : diagnosis.autoPatched
                        ? `死循环排障(机械修补) ${diagnosis.rootCause}`
                        : `死循环排障 ${diagnosis.rootCause}（已注入 fixPlan）`,
                  };
                  continue;
                }
              }
              const prevUnstick =
                blenderContinue && this.img2thingjsRoot
                  ? loadUnstickDiagnosis(
                      caseDir(
                        this.img2thingjsRoot,
                        continueCase,
                        img2UserId,
                      ),
                    )
                  : null;
              yield {
                type: infraFail ? "error" : "status",
                message: infraFail
                  ? `体块评分脚本异常，连跑已停。请修复 score_blockout_likeness.py 后新开一句：「立刻 capture blockout 重新评分」。`
                  : [
                      `维修轮后 ${forcedPhase} 仍未推进，已暂停自动连跑（会话保留，可新开一句继续）。`,
                      prevUnstick
                        ? `排障摘要：${prevUnstick.rootCause} → ${(prevUnstick.fixPlan || []).slice(0, 2).join("；")}`
                        : "",
                      `请新开一句：「立刻写 ${forcedPhase === "form" ? (blenderContinue ? "form-refinement（环楼细部/Solidify，禁只正面）" : "form-refinement（facade-*）") : forcedPhase === "material" ? "material-pass（paint→assets）" : forcedPhase === "blockout" ? "blockout 并 capture" : forcedPhase === "review" ? `review_img2blender_stage stage=${(stallInspect as { stageReviewPending?: string | null })?.stageReviewPending || "structural"}` : forcedPhase}；禁止 inspect。」`,
                    ]
                      .filter(Boolean)
                      .join(""),
              };
              this.sessions.save(session);
              yield { type: "done", sessionId: session.id };
              return;
            }
            const stallElevs = (
              stallInspect as { evidenceElevations?: string[] }
            )?.evidenceElevations;
            const nudgeText = [
              buildForcedAdvanceNudge({
              caseName: continueCase,
              phase: forcedPhase,
              hasHandoff: fs.existsSync(handoffPath),
              hasStructuralParts: fs.existsSync(partsPath),
              nudgeIndex: phaseAdvanceNudges,
              maxNudges: maxPhaseAdvanceNudges,
              likenessReasons: (
                stallInspect as { blockoutLikenessReasons?: string[] }
              )?.blockoutLikenessReasons,
              fixHints: [
                ...((
                  stallInspect as { blockoutFamilyMismatchReason?: string | null }
                )?.blockoutFamilyMismatchReason
                  ? [
                      String(
                        (
                          stallInspect as {
                            blockoutFamilyMismatchReason?: string | null;
                          }
                        ).blockoutFamilyMismatchReason,
                      ),
                    ]
                  : []),
                ...((
                  stallInspect as { blockoutLikenessFixHints?: string[] }
                )?.blockoutLikenessFixHints || []),
              ],
              multiView: Array.isArray(stallElevs) && stallElevs.length >= 2,
              blockoutWeak: Boolean(
                (stallInspect as { blockoutWeak?: boolean })?.blockoutWeak ||
                  (stallInspect as { blockoutFamilyMismatch?: boolean })
                    ?.blockoutFamilyMismatch ||
                  (stallInspect as { isStub?: boolean })?.isStub,
              ),
              blender: blenderContinue,
              assetPngCount: Number(
                (stallInspect as { assetPngCount?: number })?.assetPngCount ?? 0,
              ),
              materialHungCount: Number(
                (stallInspect as { materialHungCount?: number })
                  ?.materialHungCount ?? 0,
              ),
              cliError: (() => {
                if (!blenderContinue || !this.img2thingjsRoot || !img2UserId) {
                  return "";
                }
                const cli = readBlenderCliStatus(
                  caseDir(this.img2thingjsRoot, continueCase, img2UserId),
                );
                return cli.ok === false ? cli.error : "";
              })(),
              stageReviewPending:
                (stallInspect as { stageReviewPending?: string | null })
                  ?.stageReviewPending || null,
              stageReviewIssues: (
                stallInspect as { stageReviewIssues?: string[] }
              )?.stageReviewIssues,
              stageReviewFix: (
                stallInspect as { stageReviewFix?: string[] }
              )?.stageReviewFix,
            }),
              this.img2thingjsRoot && img2UserId
                ? modelingDetailContinueBlock(
                    caseDir(this.img2thingjsRoot, continueCase, img2UserId),
                  )
                : "",
            ]
              .filter(Boolean)
              .join("\n");
            const nudgeImgs =
              forcedPhase === "blockout" && this.img2thingjsRoot && img2UserId
                ? loadBlockoutVisionImages(
                    this.img2thingjsRoot,
                    continueCase,
                    img2UserId,
                  )
                : forcedPhase &&
                    this.img2thingjsRoot &&
                    img2UserId &&
                    /^(structural|form|material|review|review-fix)$/.test(
                      forcedPhase,
                    )
                  ? loadEvidenceVisionImages(
                      this.img2thingjsRoot,
                      continueCase,
                      img2UserId,
                      4,
                    )
                  : [];
            session.messages.push({
              role: "user",
              content: buildUserContent(
                withUserModelingPrompt(
                  nudgeImgs.length
                    ? `${nudgeText}\n\n（已附证据/cmp 图：结构造型材质请看齐全部视角标签；体块只对 captureView）`
                    : `${nudgeText}\n\n（磁盘上暂无可用附图；仍须按路径打开 renders/cmp-blockout.png 或 references/*，禁止声称没图就停）`,
                ),
                nudgeImgs,
              ),
            });
            yield {
              type: "status",
              message: `强制推进 ${forcedPhase}（${phaseAdvanceNudges}/${maxPhaseAdvanceNudges}）`,
            };
          } else if (factoryAdvanced || productive) {
            stallHits = 0;
            lastStatusFingerprint = "";
          } else if (
            isStatusOnlyBlurb(assistantText) ||
            (fp && fp === lastStatusFingerprint) ||
            (calls.length > 0 &&
              calls.every((c) =>
                /^(inspect_img2thingjs_factory|inspect_img2blender_scene|continue_img2thingjs_case|continue_img2blender_case|list_img2thingjs_cases|read_img2thingjs_case_file|read_img2blender_file|get_img2thingjs_continue)$/.test(
                  c.function.name,
                ),
              )) ||
            calls.length === 0
          ) {
            stallHits += 1;
            lastStatusFingerprint = fp || lastStatusFingerprint;
          }
          if (stallHits >= 3) {
            if (
              blenderContinue &&
              continueCase &&
              img2UserId &&
              this.img2thingjsRoot
            ) {
              const uDir = caseDir(
                this.img2thingjsRoot,
                continueCase,
                img2UserId,
              );
              const bi = inspectBlenderCase({
                caseDir: uDir,
                userId: img2UserId,
                caseName: continueCase,
              });
              const cliStall = readBlenderCliStatus(uDir);
              const uFp = computeUnstickFingerprint({
                hint: bi.hint,
                nextPass: bi.nextPass,
                scriptMtimeMs: lastFactoryMtime,
                materialHungCount: bi.materialHungCount,
                assetPngCount: bi.assetPngCount,
                cliOk: cliStall.ok,
                cliError: cliStall.error,
              });
              if (
                uFp !== lastUnstickFingerprint &&
                shouldAllowAnotherUnstick({
                  caseDir: uDir,
                  fingerprint: uFp,
                  nextPass: bi.nextPass,
                  cliOk: cliStall.ok,
                })
              ) {
                const diagnosis = diagnoseUnstick({
                  caseName: continueCase,
                  caseDir: uDir,
                  inspect: bi,
                  recentFingerprint: uFp,
                });
                if (diagnosis.autoPatched) {
                  try {
                    await afterBlenderScriptWrite({
                      caseDir: uDir,
                      userId: img2UserId,
                      caseName: continueCase,
                    });
                  } catch {
                    /* ignore */
                  }
                }
                unstickInjected = true;
                lastUnstickFingerprint = diagnosis.fingerprint || uFp;
                stallHits = 0;
                phaseAdvanceNudges = 0;
                lastStatusFingerprint = "";
                session.messages.push({
                  role: "user",
                  content: buildUnstickNudge(diagnosis),
                });
                yield {
                  type: "status",
                  message: diagnosis.autoPatched
                    ? `死循环排障(机械修补) ${diagnosis.rootCause}（空转检测）`
                    : `死循环排障 ${diagnosis.rootCause}（空转检测注入）`,
                };
              } else {
                const prev = loadUnstickDiagnosis(uDir);
                yield {
                  type: "error",
                  message: [
                    "检测到空转且已排障过一次仍未推进。已停止连跑。",
                    prev
                      ? `排障：${prev.rootCause} → ${(prev.fixPlan || []).slice(0, 2).join("；")}`
                      : "对照 unstick-diagnosis / cmp 改几何后新开一句。",
                  ].join(""),
                };
                this.sessions.save(session);
                yield { type: "done", sessionId: session.id };
                return;
              }
            } else {
            let stallHint = blenderContinue
              ? "立刻 write scripts/build_scene.py 推进当前未完成档，禁止再贴状态摘要。"
              : "立刻 write createThingModel.js 推进当前未完成档，禁止再贴状态摘要。";
            let stallPreface =
              "检测到空转：模型反复复述状态却不推进 factory。已停止连跑。";
            if (stallInspect) {
              if ((stallInspect as { needsStageReview?: boolean }).needsStageReview) {
                const st =
                  (stallInspect as { stageReviewPending?: string | null })
                    .stageReviewPending || "structural";
                stallPreface =
                  "检测到空转：硬门禁已过但未做阶段验收。已停止连跑。";
                stallHint = `立刻 review_img2blender_stage(stage=${st})；fail 再按 issues 小改。`;
              } else if (stallInspect.blockoutTodo) {
                stallPreface = blenderContinue
                  ? "检测到空转：Blender 体块门禁未过。已停止连跑。"
                  : "检测到空转：体块门禁未过，模型却在反复 inspect/复述。已停止连跑。";
                stallHint = blenderContinue
                  ? `立刻 rewrite build_scene.py 对照 cmp-blockout：${(stallInspect.blockoutLikenessFixHints || []).slice(0, 1).join("") || "按 reference 改主体个数/高宽比"}；EMPTY_SCENE=False；禁止跳 structural。`
                  : `立刻按 fixHints 改 blockout 并 write + capture（禁止跳 structural）。${(stallInspect.blockoutLikenessFixHints || []).slice(0, 1).join("") || "对照 cmp：改主体位置/高宽比/长轴方向"}；若 likeness 已过则写 handoff 进 structural。`;
              } else if (stallInspect.needsStructuralWork) {
                stallPreface = blenderContinue
                  ? "检测到空转：体块已过，但未 write structural-pass。已停止连跑。"
                  : "检测到空转：体块门禁已过，但模型未 write structural-pass。已停止连跑。";
                stallHint = blenderContinue
                  ? "立刻 write_img2blender_scene：SCULPT_PASS='structural-pass'；对照 reference 做入口+按层 front-band；禁止通高竖凹+贴图；禁止跳档。"
                  : "立刻 write createThingModel.js：SCULPT_PASS='structural-pass'，按 structural-parts 做 mass-* 壳内拆分；禁止再贴粘土清单/禁止只 inspect。";
              } else if (stallInspect.formTodo) {
                stallPreface = blenderContinue
                  ? "检测到空转：结构已过，却跳过造型直接贴图。已停止连跑。"
                  : "检测到空转：结构已过，但模型未 write form-refinement。已停止连跑。";
                stallHint = blenderContinue
                  ? "立刻 write_img2blender_scene：SCULPT_PASS='form-refinement'；对照 reference 做门厅/阳台/屋顶机房或 Solidify；禁止 Boolean 次数糊弄；禁止跳 material。"
                  : "立刻 write form-refinement：SCULPT_PASS='form-refinement'，建 facade-* 分面薄板；禁止再贴状态摘要。";
              } else if (stallInspect.materialTodo) {
                stallPreface = blenderContinue
                  ? "检测到空转：造型已过，但材质三步未完成（paint→assets→挂图）。已停止连跑。"
                  : "检测到空转：造型已过，但模型未做 material-pass。已停止连跑。";
                stallHint = blenderContinue
                  ? "立刻 write paint_facade_free.py → assets≥2 png → 再 write material-pass 挂 mass-*；assets 空禁止写 material。"
                  : "立刻 material-pass：paint_facade_free.py → assets → 挂 facade-*；禁止再贴状态摘要。";
              }
            }
            yield {
              type: "error",
              message: `${stallPreface}请新开一句：「${stallHint}」`,
            };
            this.sessions.save(session);
            yield { type: "done", sessionId: session.id };
            return;
            }
          }
        }

        if (calls.length === 0) {
          if (
            continueMode &&
            continueCase &&
            img2UserId &&
            this.img2thingjsRoot &&
            nudgeCount < 4
          ) {
            const inspect = inspectForContinue({
              blender: blenderContinue,
              root: this.img2thingjsRoot,
              caseName: continueCase,
              userId: img2UserId,
              editorPort: this.img2thingjsEditorPort,
            });
            if (pipelineIncomplete(inspect)) {
              if (
                captureBlockHits >= 2 ||
                (captureBlockHits >= 1 &&
                  isCaptureGateBlocked(assistantText) &&
                  /停止|无法继续|等.*修复|修 capture/i.test(assistantText))
              ) {
                yield {
                  type: "error",
                  message:
                    "任务停在截图门禁（captureOk=false）。优先自查并修好 createThingModel.js（常见：sixty* TDZ / 错误 ThingJS API → 永远 loading），再 capture；不是只重试 Playwright。",
                };
                this.sessions.save(session);
                yield { type: "done", sessionId: session.id };
                return;
              }
              nudgeCount += 1;
              const blockoutTodo = Boolean(
                (inspect as { blockoutTodo?: boolean }).blockoutTodo ||
                  (inspect as { blockoutWeak?: boolean }).blockoutWeak,
              );
              const forced =
                getForcedAdvancePhase(
                  inspect as {
                    blockoutTodo?: boolean;
                    blockoutWeak?: boolean;
                    blockoutLikenessOk?: boolean;
                    blockoutLikenessRequired?: boolean;
                    needsStructuralWork?: boolean;
                    needsStageReview?: boolean;
                    stageReviewPending?: string | null;
                    formTodo?: boolean;
                    materialTodo?: boolean;
                    floorTodo?: boolean;
                  },
                );
              const likenessFail = Boolean(
                (inspect as { blockoutLikenessRequired?: boolean })
                  .blockoutLikenessRequired &&
                  (inspect as { blockoutLikenessOk?: boolean })
                    .blockoutLikenessOk === false,
              );
              const next = blockoutTodo || forced === "blockout"
                ? "blockout"
                : forced === "review"
                  ? `review:${(inspect as { stageReviewPending?: string | null }).stageReviewPending || "structural"}`
                  : forced === "structural"
                    ? "structural-pass"
                    : forced === "form"
                      ? "form-refinement"
                      : forced === "material"
                        ? "material-pass"
                        : forced === "floor"
                          ? "floor-slab"
                          : inspect.needsStructuralWork
                            ? "structural-pass"
                            : inspect.formTodo
                              ? "form-refinement"
                              : inspect.materialTodo
                                ? "material-pass"
                                : inspect.floorTodo
                                  ? "floor-slab"
                                  : "material-pass";
              const handoffPath = path.join(
                caseDir(this.img2thingjsRoot, continueCase, img2UserId),
                "reviews",
                "editor-handoff.json",
              );
              const hasHandoff = fs.existsSync(handoffPath);
              const likenessReasonList = (
                (inspect as { blockoutLikenessReasons?: string[] })
                  .blockoutLikenessReasons || []
              );
              const likenessReasons = likenessReasonList.slice(0, 2).join("；");
              const fixHintList = (
                (inspect as { blockoutLikenessFixHints?: string[] })
                  .blockoutLikenessFixHints || []
              );
              const fixHints = fixHintList.slice(0, 3).join("\n- ");
              const elevs = (
                inspect as { evidenceElevations?: string[] }
              ).evidenceElevations;
              const multiViewCase =
                Array.isArray(elevs) && elevs.length >= 2;
              const phaseNudge =
                forced === "blockout" || blockoutTodo
                  ? buildForcedAdvanceNudge({
                      caseName: continueCase,
                      phase: "blockout",
                      hasHandoff,
                      nudgeIndex: nudgeCount,
                      maxNudges: 4,
                      likenessReasons: likenessReasonList,
                      fixHints: fixHintList,
                      multiView: multiViewCase,
                      blockoutWeak: Boolean(
                        (inspect as { blockoutWeak?: boolean }).blockoutWeak,
                      ),
                    })
                  : forced
                    ? buildForcedAdvanceNudge({
                        caseName: continueCase,
                        phase: forced,
                        hasHandoff,
                        hasStructuralParts: fs.existsSync(
                          path.join(
                            caseDir(
                              this.img2thingjsRoot!,
                              continueCase,
                              img2UserId,
                            ),
                            "reviews",
                            "structural-parts.json",
                          ),
                        ),
                        nudgeIndex: nudgeCount,
                        maxNudges: 4,
                        multiView: multiViewCase,
                        blender: blenderContinue,
                        assetPngCount: Number(
                          (inspect as { assetPngCount?: number }).assetPngCount ??
                            0,
                        ),
                        materialHungCount: Number(
                          (inspect as { materialHungCount?: number })
                            .materialHungCount ?? 0,
                        ),
                        stageReviewPending:
                          (inspect as { stageReviewPending?: string | null })
                            .stageReviewPending || null,
                        stageReviewIssues: (
                          inspect as { stageReviewIssues?: string[] }
                        ).stageReviewIssues,
                        stageReviewFix: (
                          inspect as { stageReviewFix?: string[] }
                        ).stageReviewFix,
                      })
                    : likenessFail
                      ? [
                          `纯 AI 体块剪影未过。原因：${likenessReasons || "看 cmp-blockout.png"}`,
                          fixHints
                            ? `按 fixHints：\n- ${fixHints}`
                            : "对照 cmp 改 H/W。",
                          "立刻 write + capture blockout。",
                        ].join("\n")
                      : `请立刻修改并 write_img2thingjs_case_file(src/createThingModel.js) 完成 ${next}。`;
              session.messages.push({
                role: "user",
                content: [
                  `[系统催办 ${nudgeCount}/4] 主流程未完成，禁止结束、禁止问用户确认、禁止只贴预览链接。`,
                  `case=${continueCase} next=${next}`,
                  `sculptPass=${inspect.sculptPass} structuralTodo=${inspect.structuralTodo} formTodo=${inspect.formTodo} materialTodo=${inspect.materialTodo} floorTodo=${inspect.floorTodo} needsStageReview=${(inspect as { needsStageReview?: boolean }).needsStageReview || false}`,
                  phaseNudge,
                ].join("\n"),
              });
              continue;
            }
          }

          // 局改（关连跑 + 含「继续」/local patch 语义）禁止催办 form/material，否则会
          // 把局改用户拽进连跑循环。
          if (
            !autoPipelineAllowed &&
            continueCase &&
            img2UserId &&
            this.img2thingjsRoot
          ) {
            const inspect = inspectForContinue({
              blender: blenderContinue,
              root: this.img2thingjsRoot,
              caseName: continueCase,
              userId: img2UserId,
              editorPort: this.img2thingjsEditorPort,
            });
            if (pipelineIncomplete(inspect)) {
              yield {
                type: "status",
                message: `局改已写入，不推进 ${inspect.formTodo ? "form-refinement" : "material-pass"}（自动连跑已关）。请硬刷新预览核对。`,
              };
              this.sessions.save(session);
              yield { type: "done", sessionId: session.id };
              return;
            }
          }

          // 催办耗尽：先强制维修轮（机械剥 Cycles + unstick）；维修轮后再暂停。
          if (
            continueMode &&
            continueCase &&
            img2UserId &&
            this.img2thingjsRoot &&
            nudgeCount >= 4
          ) {
            const inspect = inspectForContinue({
              blender: blenderContinue,
              root: this.img2thingjsRoot,
              caseName: continueCase,
              userId: img2UserId,
              editorPort: this.img2thingjsEditorPort,
            });
            if (pipelineIncomplete(inspect)) {
              if (blenderContinue) {
                const uDir = caseDir(
                  this.img2thingjsRoot,
                  continueCase,
                  img2UserId,
                );
                const bi = inspectBlenderCase({
                  caseDir: uDir,
                  userId: img2UserId,
                  caseName: continueCase,
                });
                const cliNudge = readBlenderCliStatus(uDir);
                const uFp = computeUnstickFingerprint({
                  hint: bi.hint,
                  nextPass: bi.nextPass,
                  scriptMtimeMs: lastFactoryMtime,
                  materialHungCount: bi.materialHungCount,
                  assetPngCount: bi.assetPngCount,
                  cliOk: cliNudge.ok,
                  cliError: cliNudge.error,
                });
                const allowUnstick =
                  uFp !== lastUnstickFingerprint &&
                  shouldAllowAnotherUnstick({
                    caseDir: uDir,
                    fingerprint: uFp,
                    nextPass: bi.nextPass,
                    cliOk: cliNudge.ok,
                  });
                if (allowUnstick || !repairRoundUsed) {
                  const diagnosis = diagnoseUnstick({
                    caseName: continueCase,
                    caseDir: uDir,
                    inspect: bi,
                    recentFingerprint: uFp,
                  });
                  if (diagnosis.autoPatched) {
                    try {
                      await afterBlenderScriptWrite({
                        caseDir: uDir,
                        userId: img2UserId,
                        caseName: continueCase,
                      });
                    } catch {
                      /* ignore */
                    }
                  }
                  const asRepair = !allowUnstick;
                  if (asRepair) repairRoundUsed = true;
                  unstickInjected = true;
                  lastUnstickFingerprint = diagnosis.fingerprint || uFp;
                  nudgeCount = 0;
                  stallHits = 0;
                  lastStatusFingerprint = "";
                  session.messages.push({
                    role: "user",
                    content: buildUnstickNudge(diagnosis, {
                      repairRound: asRepair,
                    }),
                  });
                  yield {
                    type: "status",
                    message: asRepair
                      ? diagnosis.autoPatched
                        ? `维修轮：机械修补 ${diagnosis.rootCause}（催办耗尽）`
                        : `维修轮：已注入排障 ${diagnosis.rootCause}（催办耗尽）`
                      : diagnosis.autoPatched
                        ? `死循环排障(机械修补) ${diagnosis.rootCause}（催办耗尽前）`
                        : `死循环排障 ${diagnosis.rootCause}（催办耗尽前注入）`,
                  };
                  continue;
                }
              }
              const stuck =
                (inspect as { needsStageReview?: boolean }).needsStageReview
                  ? `review:${(inspect as { stageReviewPending?: string | null }).stageReviewPending || "structural"}`
                  : inspect.blockoutTodo
                    ? "blockout"
                    : inspect.needsStructuralWork
                      ? "structural-pass"
                      : inspect.formTodo
                        ? "form-refinement"
                        : inspect.materialTodo
                          ? "material-pass"
                          : inspect.floorTodo
                            ? "floor"
                            : "当前档";
              const prevUnstick = blenderContinue
                ? loadUnstickDiagnosis(
                    caseDir(
                      this.img2thingjsRoot,
                      continueCase,
                      img2UserId,
                    ),
                  )
                : null;
              yield {
                type: "status",
                message: [
                  `维修轮后 ${stuck} 仍未推进，已暂停自动连跑（会话保留，可新开一句继续）。`,
                  prevUnstick
                    ? `排障：${prevUnstick.rootCause} → ${(prevUnstick.fixPlan || []).slice(0, 2).join("；")}`
                    : "对照 cmp / fixHints 改几何后新开一句继续；勿空转 inspect。",
                ].join(""),
              };
              this.sessions.save(session);
              yield { type: "done", sessionId: session.id };
              return;
            }
          }

          this.sessions.save(session);
          yield { type: "done", sessionId: session.id };
          return;
        }

        for (const call of calls) {
          yield {
            type: "tool_call",
            id: call.id,
            name: call.function.name,
            arguments: call.function.arguments,
          };

          const tool = this.toolMap.get(call.function.name);
          let result: string;
          if (!tool) {
            result = `未知工具: ${call.function.name}`;
          } else {
            try {
              const stallHint = validateStreamingWriteArgs(
                call.function.name,
                call.function.arguments,
              );
              if (stallHint) {
                result = stallHint;
              } else {
                const args = parseArgs(call.function.arguments);
                result = await tool.execute(args, {
                  skills: this.skills,
                  workspaceDir: this.workspaceDir,
                  img2thingjsRoot: this.img2thingjsRoot,
                  img2thingjsEditorPort: this.img2thingjsEditorPort,
                  img2UserId: img2UserId || undefined,
                  img2ActiveCase: continueCase || caseName || undefined,
                  autoPipelineAllowed,
                  loadedSkills,
                  forceWritePhase,
                  llm: {
                    apiKey: llm.apiKey,
                    baseURL: llm.baseURL,
                    model: llm.model,
                  },
                  onSkillLoaded: (n) => {
                    loadedSkills.add(n);
                  },
                });
                if (
                  call.function.name === "load_skill" &&
                  typeof args.name === "string" &&
                  loadedSkills.has(String(args.name)) &&
                  !/^skill「/.test(result)
                ) {
                  yield { type: "skill_loaded", name: args.name };
                }
              }
            } catch (err) {
              result = `工具执行失败: ${
                err instanceof Error ? err.message : String(err)
              }`;
            }
          }

          yield {
            type: "tool_result",
            id: call.id,
            name: call.function.name,
            result,
          };

          if (
            isCaptureRelatedTool(call.function.name) &&
            isCaptureGateBlocked(result) &&
            !/factoryBootBroken|无法启动预览|跳过 Playwright：factory/i.test(result)
          ) {
            captureBlockHits += 1;
          } else if (
            isCaptureRelatedTool(call.function.name) &&
            /"captureOk"\s*:\s*true/.test(result)
          ) {
            captureBlockHits = 0;
          }

          // Capture failed → inject factory self-check before another capture loop.
          if (
            continueMode &&
            continueCase &&
            img2UserId &&
            this.img2thingjsRoot &&
            call.function.name === "capture_img2thingjs_preview" &&
            /"captureOk"\s*:\s*false/.test(result)
          ) {
            try {
              const factoryPath = path.join(
                caseDir(this.img2thingjsRoot, continueCase, img2UserId),
                "src",
                "createThingModel.js",
              );
              const factoryContent = fs.existsSync(factoryPath)
                ? fs.readFileSync(factoryPath, "utf8")
                : "";
              const snap = inspectFactory(
                this.img2thingjsRoot,
                continueCase,
                img2UserId,
                this.img2thingjsEditorPort,
              );
              const diag = diagnosePreviewCaptureFailure({
                factoryContent,
                captureReport: result,
                factoryBootBroken: snap.factoryBootBroken,
                factoryBootBrokenReasons: snap.factoryBootBrokenReasons,
              });
              if (diag.suspectFactory) {
                session.messages.push({
                  role: "user",
                  content: [
                    `[截图失败→优先修 factory] case=${continueCase}`,
                    diag.nextAction,
                    diag.reasons.length
                      ? `已检出: ${diag.reasons.slice(0, 3).join("；")}`
                      : "预览卡 loading / 未 __REVIEW_READY，高度疑似 factory 运行时崩溃。",
                    "本轮唯一动作：write_img2thingjs_case_file → src/createThingModel.js（修 boot），然后才允许再 capture。禁止 derive/inspect 空转。",
                  ].join("\n"),
                });
                yield {
                  type: "status",
                  message: "截图失败：已注入 factory 自查催写（先修再 capture）",
                };
              }
            } catch {
              /* non-fatal */
            }
          }

          session.messages.push({
            role: "tool",
            tool_call_id: call.id,
            content: result,
          });
        }

        // CAD：工具跑完再判 P0；失败则有限次催跑，禁止落入图生 blockout。
        if (cadContinue && continueMode && continueCaseDir) {
          const ranCad = calls.some((c) =>
            /^(run_cad2blender_pipeline|continue_cad2blender_case|derive_cad_semantics)$/.test(
              c.function.name,
            ),
          );
          const cadAfter = inspectCadCase(continueCaseDir);
          const ranDerive = calls.some(
            (c) => c.function.name === "derive_cad_semantics",
          );
          const ranContinue = calls.some(
            (c) => c.function.name === "continue_cad2blender_case",
          );
          const ranOnlyPipeline =
            ranCad &&
            calls.every(
              (c) =>
                c.function.name === "run_cad2blender_pipeline" ||
                c.function.name === "load_skill" ||
                c.function.name === "list_skills" ||
                c.function.name === "inspect_cad2blender_case",
            );
          // Never declare done after pipeline-only; must have LLM derive + continue.
          if (cadAfter.ok && ranContinue) {
            yield {
              type: "status",
              message: `CAD Verify 通过：${cadAfter.selectedClusterId || ""} · exports/model.glb`,
            };
            this.sessions.save(session);
            yield { type: "done", sessionId: session.id };
            return;
          }
          if (ranCad || ranOnlyPipeline) {
            phaseAdvanceNudges += 1;
            if (phaseAdvanceNudges >= 6) {
              yield {
                type: "error",
                message: [
                  "CAD 流程多次未完成（须 LLM 分析→汇报→continue）。",
                  cadAfter.reasons.slice(0, 3).join("；") || "见工具返回",
                  (cadAfter.fixHints || []).slice(0, 2).join("；"),
                ]
                  .filter(Boolean)
                  .join(" "),
              };
              this.sessions.save(session);
              yield { type: "done", sessionId: session.id };
              return;
            }
            const next = ranOnlyPipeline || cadAfter.needsSemantics
              ? "禁止再宣称完成。立刻 derive_cad_semantics（force=true 若 analysis 非 llm）：深读图纸，写 cad-analysis，用中文向用户汇报 conclusions + modelingPlan.steps；本轮不要 continue。"
              : ranDerive && !ranContinue
                ? "若已向用户汇报过方案：现在 continue_cad2blender_case 按 modelingPlan 建模；若还没汇报，先汇报再 continue。"
                : !cadAfter.hasAnalysis || cadAfter.needsSemantics
                  ? "缺少 LLM 分析。立刻 derive_cad_semantics force=true，汇报后再 continue。"
                  : "已有 LLM 方案：continue_cad2blender_case 按方案建模并对尺。";
            session.messages.push({
              role: "user",
              content: [
                `[CAD2BLENDER] case=${continueCase}`,
                next,
                "硬规则：run_cad2blender_pipeline 只解析，绝不算出模型完成。",
                cadAfter.analysisSummary
                  ? `当前摘要：${cadAfter.analysisSummary}`
                  : "",
                `原因：${cadAfter.reasons.slice(0, 3).join("；") || "见工具返回"}`,
                (cadAfter.fixHints || []).slice(0, 2).join("；"),
              ]
                .filter(Boolean)
                .join("\n"),
            });
            yield {
              type: "status",
              message: ranOnlyPipeline
                ? `CAD 仅解析完成 → 待 LLM 读图（${phaseAdvanceNudges}/6）`
                : `CAD Analyze→Model 推进（${phaseAdvanceNudges}/6）`,
            };
          }
        }

        if (captureBlockHits >= 2 && continueMode) {
          yield {
            type: "error",
            message:
              "截图门禁多次未过。先看 capture 回报：若 sizeOk=false（图太小）或 cmp 缺失，重 capture blockout；仅当预览卡 loading / 无 __REVIEW_READY 时才查 factory TDZ/API。不要只空转截图。",
          };
          this.sessions.save(session);
          yield { type: "done", sessionId: session.id };
          return;
        }
      }

      yield {
        type: "error",
        message: `达到最大工具轮次 (${this.maxToolRounds})`,
      };
      this.sessions.save(session);
    } catch (err) {
      const aborted =
        params.signal?.aborted ||
        (err instanceof Error &&
          (err.name === "AbortError" || /已取消|aborted/i.test(err.message)));
      session.messages = repairToolCallPairs(
        session.messages,
        aborted ? "工具调用已取消" : "工具调用中断",
      );
      this.sessions.save(session);
      yield {
        type: "error",
        message: aborted ? "已取消" : formatLlmError(err),
      };
    }
  }
}

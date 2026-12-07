/**
 * Agent tools for CAD2Blender P1 (single-unit exterior via LLM semantics).
 */
import fs from "node:fs";
import path from "node:path";
import type { ToolDefinition } from "../tools/builtin";
import {
  continueCadExterior,
  inspectCadCase,
  isCadCase,
  runCadPipeline,
} from "./cad2blender";
import {
  CAD_ANALYSIS_REL,
  deriveCadAnalysisWithLlm,
  readCadAnalysis,
} from "./cadAnalysis";
import {
  CAD_SEMANTICS_REL,
  readCadClusters,
  readCadSemantics,
  refreshCadBriefAfterSemantics,
} from "./cadSemantics";
import { caseDir } from "./service";

function requireUserId(ctx: { img2UserId?: string }): string {
  return String(ctx.img2UserId || "admin").trim() || "admin";
}

function requireRoot(ctx: { img2thingjsRoot?: string }): string {
  const r = String(ctx.img2thingjsRoot || "").trim();
  if (!r) throw new Error("未配置 IMG2THINGJS_ROOT");
  return r;
}

function findCadSource(dir: string): string | null {
  const candidates = [
    path.join(dir, "cad", "source.dxf"),
    path.join(dir, "cad", "source.dwg"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  const cadDir = path.join(dir, "cad");
  if (!fs.existsSync(cadDir)) return null;
  const hit = fs
    .readdirSync(cadDir)
    .find((f) => /\.(dxf|dwg)$/i.test(f));
  return hit ? path.join(cadDir, hit) : null;
}

export const cad2blenderTools: ToolDefinition[] = [
  {
    name: "inspect_cad2blender_case",
    description:
      "【CAD】体检 Analyze→Model→Verify：brief/semantics/脚本/GLB/对尺。" +
      "成功=brief.ready + mass-floor + verify.ok，不是全图挤墙。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string", description: "case 名" },
      },
      required: ["case"],
    },
    execute: async (args, ctx) => {
      const name = String(args.case || "").trim();
      const dir = caseDir(requireRoot(ctx), name, requireUserId(ctx));
      const inspect = inspectCadCase(dir);
      return JSON.stringify({ case: name, cad: true, ...inspect }, null, 2);
    },
  },
  {
    name: "run_cad2blender_pipeline",
    description:
      "【CAD·Analyze 仅解析】DXF/DWG → manifest → clusters → brief。" +
      "本工具绝不生成 GLB/体块。下一步必须 derive_cad_semantics（LLM 读图汇报），再 continue 建模。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string", description: "case 名" },
        cadPath: {
          type: "string",
          description: "可选：本机绝对路径 .dxf/.dwg；默认读 case/cad/",
        },
        skipBlender: {
          type: "boolean",
          description: "仅解析/生成脚本，不跑 Blender",
        },
      },
      required: ["case"],
    },
    execute: async (args, ctx) => {
      const name = String(args.case || "").trim();
      const root = requireRoot(ctx);
      const user = requireUserId(ctx);
      const dir = caseDir(root, name, user);
      const cadPath =
        String(args.cadPath || "").trim() || findCadSource(dir) || "";
      if (!cadPath) {
        return (
          "缺少 CAD 文件。请把 .dxf/.dwg 放到 " +
          `${path.join(dir, "cad")}/ 或传 cadPath。`
        );
      }
      const result = await runCadPipeline({
        img2Root: root,
        caseDir: dir,
        cadAbsPath: cadPath,
        runBlender: args.skipBlender !== true,
      });
      return JSON.stringify(
        {
          ...result,
          next:
            result.error ||
            "立刻 derive_cad_semantics（LLM 深读→结论+方案，向用户汇报）→ 再 continue_cad2blender_case。本步不出模型。",
          modeled: false,
        },
        null,
        2,
      );
    },
  },
  {
    name: "derive_cad_semantics",
    description:
      "【CAD·Analyze·必做】LLM 深读 CAD（全图+各层裁剪）→ 写 cad-analysis.json（结论+建模方案）" +
      "并同步 cad-semantics / drawing-brief。无 analysis 禁止 continue 建模。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string" },
        clusterId: {
          type: "string",
          description: "可选：指定 unit-XX；默认面积最大户",
        },
        force: { type: "boolean", description: "已有 analysis 时强制重分析" },
      },
      required: ["case"],
    },
    execute: async (args, ctx) => {
      const name = String(args.case || "").trim();
      const root = requireRoot(ctx);
      const dir = caseDir(root, name, requireUserId(ctx));
      if (!isCadCase(dir) && !findCadSource(dir)) {
        return "本案不是 CAD 案。";
      }
      const analysisExisting = path.join(dir, CAD_ANALYSIS_REL);
      const existingAnalysis = readCadAnalysis(dir);
      const existingIsLlm =
        Boolean(existingAnalysis) &&
        String(existingAnalysis?.source || "") === "llm";
      if (
        fs.existsSync(analysisExisting) &&
        existingIsLlm &&
        args.force !== true
      ) {
        const sem = readCadSemantics(dir);
        refreshCadBriefAfterSemantics({ img2Root: root, caseDir: dir });
        return JSON.stringify({
          ok: true,
          reused: true,
          path: CAD_ANALYSIS_REL,
          semanticsPath: CAD_SEMANTICS_REL,
          brief: "reviews/cad-drawing-brief.json",
          summary: existingAnalysis?.summary,
          conclusions: existingAnalysis?.conclusions,
          modelingPlan: existingAnalysis?.modelingPlan,
          semantics: sem,
          hint: "【必须】先用中文向用户完整汇报 conclusions + modelingPlan.steps，再 continue。禁止跳过汇报。",
        });
      }
      let clusters = readCadClusters(dir);
      if (!clusters?.clusters?.length) {
        const cadPath = findCadSource(dir);
        if (!cadPath) {
          return "缺少 cad-clusters 且无 CAD 源文件。先上传 DXF/DWG 再 run_cad2blender_pipeline。";
        }
        await runCadPipeline({
          img2Root: root,
          caseDir: dir,
          cadAbsPath: cadPath,
          runBlender: false,
        });
        clusters = readCadClusters(dir);
      }
      if (!clusters?.clusters?.length) {
        return "聚类失败：cad-clusters 为空。";
      }
      if (!ctx.llm?.apiKey) {
        throw new Error("derive_cad_semantics 需要 LLM（vision）深读图纸");
      }
      const { analysis, semantics } = await deriveCadAnalysisWithLlm({
        llm: {
          apiKey: ctx.llm.apiKey,
          baseURL: ctx.llm.baseURL,
          model: ctx.llm.model,
        },
        caseName: name,
        caseDir: dir,
        clusterId: String(args.clusterId || "").trim() || undefined,
        img2Root: root,
      });
      return JSON.stringify(
        {
          ok: true,
          reused: false,
          path: CAD_ANALYSIS_REL,
          semanticsPath: CAD_SEMANTICS_REL,
          brief: "reviews/cad-drawing-brief.json",
          summary: analysis.summary,
          conclusions: analysis.conclusions,
          perFloor: analysis.perFloor,
          modelingPlan: analysis.modelingPlan,
          missingFromDrawings: analysis.missingFromDrawings,
          risks: analysis.risks,
          semantics,
          hint:
            "【必须】先用中文向用户汇报：读图结论 + 建模方案步骤；" +
            "用户无异议后再 continue_cad2blender_case 按方案建模。禁止跳过汇报直接挤盒子。",
        },
        null,
        2,
      );
    },
  },
  {
    name: "continue_cad2blender_case",
    description:
      "【CAD·Model+Verify】必须已有 cad-analysis（结论+方案）且 brief.ready：" +
      "按建模方案生成 mass-floor、Blender 导出、对尺。无 analysis 时提示 derive。",
    parameters: {
      type: "object",
      properties: {
        case: { type: "string" },
      },
      required: ["case"],
    },
    execute: async (args, ctx) => {
      const name = String(args.case || "").trim();
      const root = requireRoot(ctx);
      const dir = caseDir(root, name, requireUserId(ctx));
      if (!isCadCase(dir) && !findCadSource(dir)) {
        return "本案不是 CAD 案。图生请用 continue_img2blender_case。";
      }
      {
        const analysis = readCadAnalysis(dir);
        const analysisOk =
          Boolean(analysis) &&
          String(analysis?.source || "") === "llm" &&
          Boolean(readCadSemantics(dir));
        if (!analysisOk) {
          const clusters = readCadClusters(dir);
          return JSON.stringify({
            ok: false,
            needsSemantics: true,
            needsAnalysis: true,
            clusterCount: clusters?.clusterCount || 0,
            defaultClusterId: clusters?.defaultClusterId || null,
            next: "derive_cad_semantics",
            error:
              "缺少 LLM 读图分析（cad-analysis.source 须为 llm）。先 derive_cad_semantics 并汇报，禁止未分析就建模。",
          });
        }
      }
      const result = await continueCadExterior({
        img2Root: root,
        caseDir: dir,
        runBlender: true,
      });
      const inspect = inspectCadCase(dir);
      return JSON.stringify(
        {
          workflow: "cad2blender",
          skill: "cad2blender",
          mode: "exterior-unit",
          result,
          inspect,
          next: inspect.ok
            ? "Verify 通过：exports/model.glb（可楼层展开预览）"
            : (inspect.fixHints || []).join("；"),
        },
        null,
        2,
      );
    },
  },
];

export const CAD2BLENDER_TOOL_NAMES = new Set(
  cad2blenderTools.map((t) => t.name),
);

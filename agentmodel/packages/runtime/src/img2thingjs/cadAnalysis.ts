/**
 * CAD Analyze: LLM deep-read drawings → conclusions + modeling plan.
 * Writes reviews/cad-analysis.json and drives cad-semantics / brief.
 */
import fs from "node:fs";
import path from "node:path";
import OpenAI from "openai";
import {
  type CadClustersDoc,
  type CadSemanticsDoc,
  readCadClusters,
  validateCadSemantics,
  writeCadSemantics,
  refreshCadBriefAfterSemantics,
} from "./cadSemantics";
import { fileToLlmDataUrl } from "./llmImageShrink";

export const CAD_ANALYSIS_REL = path.join("reviews", "cad-analysis.json");

export type CadAnalysisFloor = {
  level: number;
  label?: string;
  clusterId?: string;
  role?: string;
  observations?: string[];
  useForMass?: boolean;
  facade?: {
    entry?: boolean;
    balcony?: boolean;
    windowRhythm?: string;
    notes?: string;
  };
};

export type CadModelingPlan = {
  strategy: string;
  omitInteriorWalls: boolean;
  storeyHeightM: number;
  entrySide: "north" | "south" | "east" | "west";
  inventElevations: boolean;
  entryRecessM?: number;
  windowBand?: boolean;
  balcony?: boolean;
  steps: string[];
  massEnvelope: { w: number; d: number; h: number };
  selectedClusterId?: string;
  floors?: number;
  floorLabels?: string[];
};

export type CadAnalysisDoc = {
  schema: string;
  source?: string;
  summary: string;
  conclusions: string[];
  perFloor: CadAnalysisFloor[];
  modelingPlan: CadModelingPlan;
  risks?: string[];
  missingFromDrawings?: string[];
  updatedAt?: string;
};

function extractJsonObject(text: string): Record<string, unknown> | null {
  const raw = String(text || "").trim();
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fence ? fence[1].trim() : raw;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function readCadAnalysis(caseDir: string): CadAnalysisDoc | null {
  const p = path.join(caseDir, CAD_ANALYSIS_REL);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf8")) as CadAnalysisDoc;
  } catch {
    return null;
  }
}

export function writeCadAnalysis(caseDir: string, doc: CadAnalysisDoc): string {
  const full = path.join(caseDir, CAD_ANALYSIS_REL);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, JSON.stringify(doc, null, 2) + "\n", "utf8");
  return CAD_ANALYSIS_REL;
}

function loadFootprints(caseDir: string): unknown {
  const p = path.join(caseDir, "reviews", "cad-footprints.json");
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

function loadBrief(caseDir: string): unknown {
  const p = path.join(caseDir, "reviews", "cad-drawing-brief.json");
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

function loadManifestMeta(caseDir: string): Record<string, unknown> | null {
  const p = path.join(caseDir, "reviews", "cad-manifest.json");
  if (!fs.existsSync(p)) return null;
  try {
    const m = JSON.parse(fs.readFileSync(p, "utf8")) as Record<string, unknown>;
    return {
      wallCount: m.wallCount,
      layers: m.layers,
      unitNote: m.unitNote,
      bbox: m.bbox,
      scaleToMeters: m.scaleToMeters,
    };
  } catch {
    return null;
  }
}

function pushImage(
  content: OpenAI.Chat.ChatCompletionContentPart[],
  abs: string,
  label: string,
): void {
  if (!fs.existsSync(abs)) return;
  try {
    const url = fileToLlmDataUrl(abs, { maxEdge: 1280 });
    if (!url) return;
    content.push({ type: "text", text: `【附图】${label}` });
    content.push({
      type: "image_url",
      image_url: { url, detail: "high" },
    });
  } catch {
    /* skip */
  }
}

function analysisToSemantics(
  analysis: CadAnalysisDoc,
  clusters: CadClustersDoc,
): CadSemanticsDoc {
  const plan = analysis.modelingPlan;
  let entry = String(plan.entrySide || "south").toLowerCase();
  if (!/^(north|south|east|west)$/.test(entry)) entry = "south";
  const draft: CadSemanticsDoc = {
    schema: "cad2blender.semantics.v1",
    mode: "multi-floor-sheets",
    selectedClusterId: String(
      plan.selectedClusterId ||
        clusters.building?.primaryClusterId ||
        clusters.defaultClusterId ||
        "",
    ),
    floors: Number(plan.floors) || Number(clusters.building?.floorCount) || 1,
    storeyHeightM: Number(plan.storeyHeightM) || 3,
    wallHeightM: Number(plan.storeyHeightM) || 3,
    massEnvelope: plan.massEnvelope || { w: 1, d: 1, h: 3 },
    facadeHints: {
      entrySide: entry as CadSemanticsDoc["facadeHints"]["entrySide"],
      windowBand: plan.windowBand !== false,
      entryRecessM: Number(plan.entryRecessM) || 0.45,
      balcony: Boolean(plan.balcony ?? plan.inventElevations),
    },
    omitInteriorWalls: plan.omitInteriorWalls !== false,
    floorLabels: plan.floorLabels,
    source: "llm-analysis",
    note: analysis.summary,
  };
  const { fixed, ok, reasons } = validateCadSemantics(draft, clusters);
  if (!ok) {
    throw new Error(`analysis→semantics 校验失败: ${reasons.join("；")}`);
  }
  return fixed;
}

function normalizeAnalysis(
  parsed: Record<string, unknown>,
  clusters: CadClustersDoc,
): CadAnalysisDoc {
  const building = clusters.building;
  const planRaw = (parsed.modelingPlan || {}) as Record<string, unknown>;
  const envRaw = (planRaw.massEnvelope || {}) as Record<string, unknown>;
  let entry = String(planRaw.entrySide || "south").toLowerCase();
  if (!/^(north|south|east|west)$/.test(entry)) entry = "south";

  const conclusions = Array.isArray(parsed.conclusions)
    ? (parsed.conclusions as unknown[]).map((x) => String(x)).filter(Boolean)
    : [];
  const perFloor = Array.isArray(parsed.perFloor)
    ? (parsed.perFloor as CadAnalysisFloor[])
    : (building?.floors || []).map((f) => ({
        level: f.level,
        label: f.label,
        clusterId: f.clusterId,
        useForMass: true,
      }));

  const steps = Array.isArray(planRaw.steps)
    ? (planRaw.steps as unknown[]).map((x) => String(x)).filter(Boolean)
    : [
        "按各层 CAD 外轮廓凸包挤出 mass-floor-*",
        "省略室内隔墙",
        "无立面则按方案脑补门窗/入口/阳台",
      ];

  if (conclusions.length < 2) {
    conclusions.push(
      String(parsed.summary || building?.note || "多层平面叠层为一栋楼"),
    );
    conclusions.push("平面尺寸以 CAD 墙段凸包为准，禁止改写 w/d");
  }

  return {
    schema: "cad2blender.analysis.v1",
    source: "llm",
    summary: String(parsed.summary || "").trim() || "CAD 多层平面分析",
    conclusions,
    perFloor,
    modelingPlan: {
      strategy: String(planRaw.strategy || "stack-per-floor-hull"),
      omitInteriorWalls: planRaw.omitInteriorWalls !== false,
      storeyHeightM: Number(planRaw.storeyHeightM) || 3,
      entrySide: entry as CadModelingPlan["entrySide"],
      inventElevations: planRaw.inventElevations !== false,
      entryRecessM: Number(planRaw.entryRecessM) || 0.45,
      windowBand: planRaw.windowBand !== false,
      balcony: Boolean(planRaw.balcony ?? true),
      steps,
      massEnvelope: {
        w: Number(envRaw.w) || 0,
        d: Number(envRaw.d) || 0,
        h: Number(envRaw.h) || 0,
      },
      selectedClusterId: String(
        planRaw.selectedClusterId ||
          building?.primaryClusterId ||
          clusters.defaultClusterId ||
          "",
      ),
      floors:
        Number(planRaw.floors) || Number(building?.floorCount) || perFloor.length,
      floorLabels: Array.isArray(planRaw.floorLabels)
        ? (planRaw.floorLabels as string[])
        : perFloor.map((f) => String(f.label || `L${f.level}`)),
    },
    risks: Array.isArray(parsed.risks)
      ? (parsed.risks as unknown[]).map((x) => String(x))
      : [],
    missingFromDrawings: Array.isArray(parsed.missingFromDrawings)
      ? (parsed.missingFromDrawings as unknown[]).map((x) => String(x))
      : ["立面图"],
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Deep LLM read of CAD evidence → analysis + semantics + brief refresh.
 */
export async function deriveCadAnalysisWithLlm(params: {
  llm: { apiKey: string; baseURL?: string; model: string };
  caseName: string;
  caseDir: string;
  clusterId?: string;
  img2Root?: string;
}): Promise<{ analysis: CadAnalysisDoc; semantics: CadSemanticsDoc }> {
  const clusters = readCadClusters(params.caseDir);
  if (!clusters?.clusters?.length) {
    throw new Error("缺少 cad-clusters.json，先 run_cad2blender_pipeline");
  }
  const building = clusters.building;
  const footprints = loadFootprints(params.caseDir);
  const brief = loadBrief(params.caseDir);
  const manifestMeta = loadManifestMeta(params.caseDir);
  let userPrompt = "";
  try {
    const { formatUserModelingPromptForAgent } = await import("./userPrompt");
    userPrompt = formatUserModelingPromptForAgent(params.caseDir);
  } catch {
    userPrompt = "";
  }

  const evidence = {
    case: params.caseName,
    task: "先详细读图并给出结论与建模方案，再允许按方案建模。禁止未分析就挤盒子。",
    userModelingPrompt: userPrompt || null,
    manifest: manifestMeta,
    floorTitles: clusters.floorTitles,
    building,
    clusters: (clusters.clusters || []).slice(0, 14).map((c) => ({
      id: c.id,
      wallCount: c.wallCount,
      area: c.area,
      width: c.bbox?.width,
      depth: c.bbox?.depth,
      floorLabel: (c as { floorLabel?: string }).floorLabel,
      floorLevel: (c as { floorLevel?: number }).floorLevel,
      previewRel: c.previewRel,
    })),
    footprints,
    briefPartial: brief
      ? {
          status: (brief as { status?: string }).status,
          envelope: (brief as { envelope?: unknown }).envelope,
          floors: ((brief as { floors?: unknown[] }).floors || []).map(
            (f: unknown) => {
              const row = f as {
                level?: number;
                label?: string;
                clusterId?: string;
                bbox?: unknown;
                footprint?: { vertexCount?: number; area?: number };
              };
              return {
                level: row.level,
                label: row.label,
                clusterId: row.clusterId,
                bbox: row.bbox,
                footprintVerts: row.footprint?.vertexCount,
                footprintArea: row.footprint?.area,
              };
            },
          ),
        }
      : null,
  };

  const content: OpenAI.Chat.ChatCompletionContentPart[] = [
    {
      type: "text",
      text: [
        "你是资深建筑 CAD 审图 + 三维体块规划师。",
        "必须先读附图与结构化证据，输出【读图结论】和【可执行建模方案】，不要直接捏造几何。",
        "",
        "硬规则：",
        "1) 图名「首层/二层/三层平面图」= 同一栋楼不同层；同层多块是重复方案，不是多户联排。",
        "2) 跳过「天花平面图」。",
        "3) 平面外包络 w/d 必须来自 CAD（primary / 各层 bbox 或凸包），禁止改写平面尺寸。",
        "4) omitInteriorWalls=true：建外立面体块，不建室内隔墙森林。",
        "5) 无立面图时：在 modelingPlan 里明确 inventElevations=true，并写清入口朝向、是否阳台、开窗节奏。",
        "6) conclusions 至少 4 条，写清：栋数/层数、各层选用哪套平面、尺寸依据、立面缺失如何补。",
        "7) modelingPlan.steps 至少 4 步，可供下游脚本逐步执行。",
        "8) 若 evidence.userModelingPrompt 非空：须在 conclusions/modelingPlan 中体现用户提示（风格/重点/勿建项）；与 CAD 尺寸冲突时尺寸仍听 CAD。",
        "9) 只输出一个 JSON，不要 markdown。",
        "",
        "JSON schema 示例：",
        JSON.stringify(
          {
            summary: "一栋三层别墅：图面为各层平面重复出图",
            conclusions: [
              "图名确认首/二/三层，天花跳过",
              "同层多方案取墙段最密的一套叠层",
              "二层外包络最大，作标准层参考",
              "无立面：南向入口+上层阳台脑补",
            ],
            perFloor: [
              {
                level: 1,
                label: "首层平面图",
                clusterId: "unit-06",
                role: "ground",
                observations: ["南侧可能入口", "进深较大"],
                useForMass: true,
                facade: {
                  entry: true,
                  balcony: false,
                  windowRhythm: "2-bay",
                },
              },
            ],
            modelingPlan: {
              strategy: "stack-per-floor-hull",
              omitInteriorWalls: true,
              storeyHeightM: 3.0,
              entrySide: "south",
              inventElevations: true,
              entryRecessM: 0.45,
              windowBand: true,
              balcony: true,
              selectedClusterId: "unit-02",
              floors: 3,
              floorLabels: ["首层平面图", "二层平面图", "三层平面图"],
              massEnvelope: { w: 12.07, d: 13.9, h: 9 },
              steps: [
                "按 brief 各层凸包挤出 mass-floor-01..03",
                "首层南向入口凹进",
                "二三层南向加阳台板",
                "屋顶薄板 + 地面 floor",
              ],
            },
            missingFromDrawings: ["立面图", "剖面"],
            risks: ["凸包可能略大于真实外墙折线"],
          },
          null,
          2,
        ),
        "",
        "结构化证据：",
        JSON.stringify(evidence, null, 2),
      ].join("\n"),
    },
  ];

  // Attach sheet + per-floor cluster crops (vision)
  pushImage(
    content,
    path.join(params.caseDir, "renders", "cad-preview.png"),
    "全图墙线预览（仅墙段，无标注）",
  );
  const floorRows = building?.floors || [];
  for (const f of floorRows.slice(0, 4)) {
    const cl = (clusters.clusters || []).find((c) => c.id === f.clusterId);
    const rel =
      cl?.previewRel ||
      (f.clusterId ? `renders/cad-cluster-${f.clusterId}.png` : "");
    if (!rel) continue;
    pushImage(
      content,
      path.join(params.caseDir, rel),
      `L${f.level} ${f.label || ""} · ${f.clusterId}`,
    );
  }

  const client = new OpenAI({
    apiKey: params.llm.apiKey,
    baseURL: params.llm.baseURL || undefined,
  });
  const resp = await client.chat.completions.create({
    model: params.llm.model,
    messages: [
      {
        role: "system",
        content:
          "You are a CAD plan analyst. Output only one JSON: conclusions + modelingPlan. Dimensions in meters from CAD evidence.",
      },
      { role: "user", content },
    ],
    temperature: 0.25,
  });
  const text = resp.choices[0]?.message?.content || "";
  const parsed = extractJsonObject(text);
  if (!parsed) {
    throw new Error("LLM 未返回可解析的 cad-analysis JSON");
  }

  const analysis = normalizeAnalysis(parsed, clusters);
  const semantics = analysisToSemantics(analysis, clusters);
  // Lock envelope from validated semantics
  analysis.modelingPlan.massEnvelope = { ...semantics.massEnvelope };
  analysis.modelingPlan.selectedClusterId = semantics.selectedClusterId;
  analysis.modelingPlan.floors = semantics.floors;
  analysis.modelingPlan.storeyHeightM = semantics.storeyHeightM;
  analysis.modelingPlan.floorLabels = semantics.floorLabels;

  writeCadAnalysis(params.caseDir, analysis);
  writeCadSemantics(params.caseDir, semantics);
  if (params.img2Root) {
    refreshCadBriefAfterSemantics({
      img2Root: params.img2Root,
      caseDir: params.caseDir,
    });
  }

  // Merge plan into brief if present
  try {
    const briefPath = path.join(params.caseDir, "reviews", "cad-drawing-brief.json");
    if (fs.existsSync(briefPath)) {
      const b = JSON.parse(fs.readFileSync(briefPath, "utf8")) as Record<
        string,
        unknown
      >;
      b.analysisRel = CAD_ANALYSIS_REL;
      b.modelingPlan = analysis.modelingPlan;
      b.conclusions = analysis.conclusions;
      b.summary = analysis.summary;
      b.status = "ready";
      b.phase = "analyze";
      fs.writeFileSync(briefPath, JSON.stringify(b, null, 2) + "\n", "utf8");
    }
  } catch {
    /* non-fatal */
  }

  return { analysis, semantics };
}

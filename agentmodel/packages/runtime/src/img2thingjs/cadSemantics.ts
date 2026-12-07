/**
 * CAD P1: LLM derive cad-semantics.json for single-unit exterior massing.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import OpenAI from "openai";
import { fileToLlmDataUrl } from "./llmImageShrink";

export const CAD_CLUSTERS_REL = path.join("reviews", "cad-clusters.json");
export const CAD_SEMANTICS_REL = path.join("reviews", "cad-semantics.json");

export type CadCluster = {
  id: string;
  wallIds?: string[];
  wallCount?: number;
  bbox: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    width: number;
    depth: number;
  };
  area?: number;
  previewRel?: string;
};

export type CadBuildingFloor = {
  level: number;
  label?: string;
  clusterId: string;
  wallCount?: number;
  bbox?: CadCluster["bbox"];
  area?: number;
  duplicateSheets?: number;
};

export type CadClustersDoc = {
  schema?: string;
  mode?: string;
  clusterCount?: number;
  defaultClusterId?: string;
  clusters?: CadCluster[];
  building?: {
    mode?: string;
    floorCount?: number;
    floors?: CadBuildingFloor[];
    primaryClusterId?: string;
    primaryLabel?: string;
    note?: string;
  };
  floorTitles?: unknown[];
  note?: string;
};

export type CadSemanticsDoc = {
  schema: string;
  mode?: string;
  selectedClusterId: string;
  floors: number;
  storeyHeightM: number;
  wallHeightM?: number;
  massEnvelope: { w: number; d: number; h: number };
  facadeHints: {
    entrySide: "north" | "south" | "east" | "west";
    windowBand: boolean;
    entryRecessM: number;
    balcony: boolean;
  };
  omitInteriorWalls: boolean;
  floorLabels?: string[];
  source?: string;
  note?: string;
};

export function readCadClusters(caseDir: string): CadClustersDoc | null {
  const p = path.join(caseDir, CAD_CLUSTERS_REL);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf8")) as CadClustersDoc;
  } catch {
    return null;
  }
}

export function readCadSemantics(caseDir: string): CadSemanticsDoc | null {
  const p = path.join(caseDir, CAD_SEMANTICS_REL);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf8")) as CadSemanticsDoc;
  } catch {
    return null;
  }
}

export function validateCadSemantics(
  sem: CadSemanticsDoc,
  clusters: CadClustersDoc,
): { ok: boolean; reasons: string[]; fixed: CadSemanticsDoc } {
  const reasons: string[] = [];
  const list = clusters.clusters || [];
  const building = clusters.building;
  let selected = String(
    sem.selectedClusterId ||
      building?.primaryClusterId ||
      clusters.defaultClusterId ||
      "",
  ).trim();
  let cluster = list.find((c) => c.id === selected);
  if (!cluster) {
    selected = String(
      building?.primaryClusterId ||
        clusters.defaultClusterId ||
        list[0]?.id ||
        "",
    );
    cluster = list.find((c) => c.id === selected);
    if (!cluster) {
      reasons.push("无有效 selectedClusterId");
      return { ok: false, reasons, fixed: sem };
    }
    reasons.push(`cluster 不存在，已回退 ${selected}`);
  }
  const w = Number(cluster.bbox.width);
  const d = Number(cluster.bbox.depth);
  let floors = Math.round(
    Number(sem.floors) || Number(building?.floorCount) || 1,
  );
  if (!Number.isFinite(floors) || floors < 1) floors = 1;
  // 多层平面图：层数取图名解析结果，禁止 LLM 当成「10 户」压成 1 层又或乱加层
  if (building?.floorCount && building.floorCount >= 2) {
    floors = Math.max(floors, Number(building.floorCount) || floors);
  }
  floors = Math.min(40, floors);
  let storey = Number(sem.storeyHeightM || sem.wallHeightM || 3);
  if (!Number.isFinite(storey)) storey = 3;
  storey = Math.max(2.4, Math.min(4.5, storey));
  let h = Number(sem.massEnvelope?.h);
  if (!Number.isFinite(h) || h < storey) h = floors * storey;
  h = Math.max(storey, Math.min(120, h));

  // Plan w/d locked to CAD
  const envW = w;
  const envD = d;
  if (sem.massEnvelope) {
    const dw = Math.abs(Number(sem.massEnvelope.w) - w) / Math.max(w, 0.1);
    const dd = Math.abs(Number(sem.massEnvelope.d) - d) / Math.max(d, 0.1);
    if (dw > 0.05 || dd > 0.05) {
      reasons.push("平面 w/d 与 CAD cluster 偏差>5%，已强制用 CAD bbox");
    }
  }

  let entry = String(sem.facadeHints?.entrySide || "south").toLowerCase();
  if (!/^(north|south|east|west)$/.test(entry)) entry = "south";

  const fixed: CadSemanticsDoc = {
    schema: "cad2blender.semantics.v1",
    mode:
      sem.mode ||
      building?.mode ||
      clusters.mode ||
      "multi-floor-sheets",
    selectedClusterId: selected,
    floors,
    storeyHeightM: storey,
    wallHeightM: storey,
    massEnvelope: {
      w: Math.round(envW * 1000) / 1000,
      d: Math.round(envD * 1000) / 1000,
      h: Math.round(h * 1000) / 1000,
    },
    facadeHints: {
      entrySide: entry as CadSemanticsDoc["facadeHints"]["entrySide"],
      windowBand: sem.facadeHints?.windowBand !== false,
      entryRecessM: Math.max(
        0.15,
        Math.min(1.2, Number(sem.facadeHints?.entryRecessM) || 0.45),
      ),
      balcony: Boolean(sem.facadeHints?.balcony),
    },
    omitInteriorWalls: true,
    floorLabels:
      sem.floorLabels ||
      (building?.floors || []).map((f) => String(f.label || `L${f.level}`)),
    source: sem.source || "llm",
    note:
      sem.note ||
      building?.note ||
      "一栋楼多层平面叠层，不是多户",
  };
  return { ok: reasons.every((r) => !r.includes("无有效")), reasons, fixed };
}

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

export async function deriveCadSemanticsWithLlm(params: {
  llm: { apiKey: string; baseURL?: string; model: string };
  caseName: string;
  caseDir: string;
  clusterId?: string;
}): Promise<CadSemanticsDoc> {
  const clusters = readCadClusters(params.caseDir);
  if (!clusters?.clusters?.length) {
    throw new Error("缺少 cad-clusters.json，先 run_cad2blender_pipeline 解析聚类");
  }
  const building = clusters.building;
  const preferId =
    String(params.clusterId || "").trim() ||
    String(
      building?.primaryClusterId ||
        clusters.defaultClusterId ||
        clusters.clusters[0].id,
    );
  const focus =
    clusters.clusters.find((c) => c.id === preferId) || clusters.clusters[0];

  const summary = {
    case: params.caseName,
    mode: clusters.mode,
    building,
    defaultClusterId: clusters.defaultClusterId,
    clusterCount: clusters.clusterCount,
    note: "图面上多块通常是同一栋楼的各层平面图（首层/二层/三层…），同一层可能重复出图多次——不是十户联排。",
    clusters: clusters.clusters.slice(0, 12).map((c) => ({
      id: c.id,
      wallCount: c.wallCount,
      area: c.area,
      bbox: c.bbox,
      floorLabel: (c as { floorLabel?: string }).floorLabel,
      floorLevel: (c as { floorLevel?: number }).floorLevel,
    })),
    focus: {
      id: focus.id,
      wallCount: focus.wallCount,
      area: focus.area,
      bbox: focus.bbox,
    },
  };

  const content: OpenAI.Chat.ChatCompletionContentPart[] = [
    {
      type: "text",
      text: [
        "你是建筑平面图语义分析器。任务：把 CAD【多层平面图】理解成【一栋楼】外立面体块。",
        "硬规则：",
        "1) 图名含「首层/二层/三层平面图」= 同一栋楼的不同层；禁止当成多户联排。",
        "2) floors = building.floorCount（或图名最高层）。selectedClusterId 用 primaryClusterId（典型标准层外包络）。",
        "3) omitInteriorWalls 必须 true；不要室内隔墙森林。",
        "4) massEnvelope.w/d 必须等于 focus.bbox 的 width/depth（米）；h≈floors*storeyHeightM。",
        "5) 跳过「天花平面图」。只输出一个 JSON，不要 markdown。",
        "JSON schema:",
        JSON.stringify(
          {
            mode: "multi-floor-sheets",
            selectedClusterId: "unit-00",
            floors: 3,
            storeyHeightM: 3.0,
            massEnvelope: { w: 12, d: 14, h: 9 },
            facadeHints: {
              entrySide: "south",
              windowBand: true,
              entryRecessM: 0.45,
              balcony: false,
            },
            omitInteriorWalls: true,
            floorLabels: ["首层平面图", "二层平面图", "三层平面图"],
            note: "一栋三层",
          },
          null,
          2,
        ),
        "数据：",
        JSON.stringify(summary, null, 2),
      ].join("\n"),
    },
  ];

  const cropRel =
    focus.previewRel || `renders/cad-cluster-${focus.id}.png`;
  const cropAbs = path.join(params.caseDir, cropRel);
  const fullPrev = path.join(params.caseDir, "renders", "cad-preview.png");
  for (const abs of [cropAbs, fullPrev]) {
    if (!fs.existsSync(abs)) continue;
    try {
      const url = fileToLlmDataUrl(abs, { maxEdge: 1280 });
      if (url) {
        content.push({
          type: "image_url",
          image_url: { url, detail: "high" },
        });
      }
    } catch {
      /* skip */
    }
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
          "Output only one JSON object for cad-semantics. Dimensions in meters from CAD.",
      },
      { role: "user", content },
    ],
    temperature: 0.2,
  });
  const text = resp.choices[0]?.message?.content || "";
  const parsed = extractJsonObject(text);
  if (!parsed) {
    throw new Error("LLM 未返回可解析的 cad-semantics JSON");
  }
  const draft = {
    schema: "cad2blender.semantics.v1",
    mode: String(parsed.mode || building?.mode || "multi-floor-sheets"),
    selectedClusterId: String(parsed.selectedClusterId || focus.id),
    floors:
      Number(parsed.floors) || Number(building?.floorCount) || 1,
    storeyHeightM: Number(parsed.storeyHeightM) || 3,
    wallHeightM: Number(parsed.wallHeightM) || Number(parsed.storeyHeightM) || 3,
    massEnvelope: (parsed.massEnvelope || {}) as {
      w: number;
      d: number;
      h: number;
    },
    facadeHints: (parsed.facadeHints || {}) as CadSemanticsDoc["facadeHints"],
    omitInteriorWalls: true,
    floorLabels: Array.isArray(parsed.floorLabels)
      ? (parsed.floorLabels as string[])
      : undefined,
    source: "llm",
    note: String(parsed.note || ""),
  } as CadSemanticsDoc;

  const { fixed, ok, reasons } = validateCadSemantics(draft, clusters);
  if (!ok) {
    throw new Error(`cad-semantics 校验失败: ${reasons.join("；")}`);
  }
  return fixed;
}

export function writeCadSemantics(
  caseDir: string,
  doc: CadSemanticsDoc,
): string {
  const full = path.join(caseDir, CAD_SEMANTICS_REL);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, JSON.stringify(doc, null, 2) + "\n", "utf8");
  return CAD_SEMANTICS_REL;
}

/** Best-effort: refresh drawing brief after semantics so Analyze→ready. */
export function refreshCadBriefAfterSemantics(params: {
  img2Root: string;
  caseDir: string;
}): void {
  try {
    const script = path.join(
      params.img2Root,
      "scripts",
      "cad2blender",
      "drawing_brief.py",
    );
    if (!fs.existsSync(script)) return;
    const py =
      String(process.env.PYTHON_PATH || process.env.PYTHON || "").trim() ||
      "python";
    spawnSync(py, [script, "--case-dir", params.caseDir], {
      cwd: path.dirname(script),
      windowsHide: true,
      encoding: "utf8",
      timeout: 60_000,
    });
  } catch {
    /* non-fatal; continue will rebuild brief */
  }
}

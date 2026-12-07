import fs from "node:fs";
import path from "node:path";
import { readUserModelingPrompt } from "./userPrompt";

/** Which modeling stages are required for this case. Blockout is always on. */
export type PipelineStages = {
  blockout: true;
  structural: boolean;
  form: boolean;
  material: boolean;
};

export const PIPELINE_STAGES_REL = path.join("reviews", "pipeline-stages.json");

export const DEFAULT_PIPELINE_STAGES: PipelineStages = {
  blockout: true,
  structural: true,
  form: true,
  material: true,
};

function asBool(v: unknown, fallback: boolean): boolean {
  if (typeof v === "boolean") return v;
  if (v === 1 || v === "1" || v === "true" || v === "on" || v === "yes")
    return true;
  if (v === 0 || v === "0" || v === "false" || v === "off" || v === "no")
    return false;
  return fallback;
}

/** Normalize raw input; blockout always true. Invalid → all-on. */
export function normalizePipelineStages(
  raw?: Partial<Record<string, unknown>> | null,
): PipelineStages {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_PIPELINE_STAGES };
  return {
    blockout: true,
    structural: asBool(raw.structural, true),
    form: asBool(raw.form, true),
    material: asBool(raw.material, true),
  };
}

/** Parse form/API fields: stageStructural / stages JSON / comma list. */
export function parsePipelineStagesFromForm(fields: {
  stageStructural?: string | null;
  stageForm?: string | null;
  stageMaterial?: string | null;
  stages?: string | null;
  pipelineStages?: string | null;
}): PipelineStages {
  const jsonRaw = fields.pipelineStages || fields.stages;
  if (jsonRaw && String(jsonRaw).trim().startsWith("{")) {
    try {
      return normalizePipelineStages(
        JSON.parse(String(jsonRaw)) as Record<string, unknown>,
      );
    } catch {
      /* fall through */
    }
  }
  // Comma list of enabled optional stages, e.g. "structural,material"
  if (jsonRaw && String(jsonRaw).includes(",")) {
    const set = new Set(
      String(jsonRaw)
        .split(/[,+\s]+/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    );
    return normalizePipelineStages({
      structural: set.has("structural") || set.has("structure"),
      form: set.has("form") || set.has("造型"),
      material: set.has("material") || set.has("材质"),
    });
  }
  // Explicit 0/1 fields — if any present, missing ones default off for clarity
  // when user toggles; if NONE present, all-on default.
  const hasAny =
    fields.stageStructural != null ||
    fields.stageForm != null ||
    fields.stageMaterial != null;
  if (!hasAny) return { ...DEFAULT_PIPELINE_STAGES };
  return normalizePipelineStages({
    structural: asBool(fields.stageStructural, false),
    form: asBool(fields.stageForm, false),
    material: asBool(fields.stageMaterial, false),
  });
}

/**
 * Free-text create prompt → stage overrides.
 * UI toggles default all-on; "白膜/不要材质" must actually skip material-pass.
 */
export function inferPipelineStageOverridesFromPrompt(
  prompt: string,
): Partial<Pick<PipelineStages, "structural" | "form" | "material">> {
  const t = String(prompt || "").replace(/\s+/g, "");
  if (!t) return {};
  const out: Partial<Pick<PipelineStages, "structural" | "form" | "material">> =
    {};
  const noMaterial =
    /不要材质|无材质|别做材质|跳过材质|不要贴图|无贴图|不要上色|白膜即可|只要白膜|仅白膜|只要白模|仅白模|简模|只要白膜即可/.test(
      t,
    );
  const massOnly =
    /只要体块|仅体块|只要白膜|只要白模|仅白膜|仅白模|不做造型|不要造型|不要细部/.test(
      t,
    );
  if (noMaterial) out.material = false;
  if (massOnly) {
    out.form = false;
    out.material = false;
  }
  return out;
}

export function applyUserPromptToPipelineStages(
  stages: PipelineStages,
  prompt: string,
): PipelineStages {
  const o = inferPipelineStageOverridesFromPrompt(prompt);
  return normalizePipelineStages({ ...stages, ...o });
}

export function readPipelineStagesFromDir(dir: string): PipelineStages {
  const full = path.join(dir, PIPELINE_STAGES_REL);
  let stages = { ...DEFAULT_PIPELINE_STAGES };
  if (fs.existsSync(full)) {
    try {
      const raw = JSON.parse(fs.readFileSync(full, "utf8")) as Record<
        string,
        unknown
      >;
      stages = normalizePipelineStages(raw);
    } catch {
      stages = { ...DEFAULT_PIPELINE_STAGES };
    }
  }
  // Prompt wins over stale all-on stages (e.g. "不要材质" but material:true on disk).
  try {
    const tip = readUserModelingPrompt(dir)?.prompt || "";
    if (tip) stages = applyUserPromptToPipelineStages(stages, tip);
  } catch {
    /* ignore */
  }
  return stages;
}

export function writePipelineStagesToDir(
  dir: string,
  stagesInput?: Partial<Record<string, unknown>> | PipelineStages | null,
  opts?: { userPrompt?: string | null },
): PipelineStages {
  let stages = normalizePipelineStages(stagesInput ?? null);
  const tip = String(opts?.userPrompt || "").trim();
  if (tip) stages = applyUserPromptToPipelineStages(stages, tip);
  fs.mkdirSync(path.join(dir, "reviews"), { recursive: true });
  const doc = {
    schema: "img2blender.pipeline-stages.v1",
    ...stages,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(
    path.join(dir, PIPELINE_STAGES_REL),
    `${JSON.stringify(doc, null, 2)}\n`,
    "utf8",
  );
  return stages;
}

export function pipelineStagesLabel(stages: PipelineStages): string {
  const parts = ["体块"];
  if (stages.structural) parts.push("结构");
  if (stages.form) parts.push("造型");
  if (stages.material) parts.push("材质");
  return parts.join("+");
}

export function stageEnabled(
  stages: PipelineStages,
  stage: "blockout" | "structural" | "form" | "material",
): boolean {
  if (stage === "blockout") return true;
  return Boolean(stages[stage]);
}

/** One-liner for continue / forced-advance prompts. */
export function pipelineStagesContinueBlock(caseDir: string): string {
  const s = readPipelineStagesFromDir(caseDir);
  const tip = readUserModelingPrompt(caseDir)?.prompt || "";
  const fromPrompt = tip
    ? inferPipelineStageOverridesFromPrompt(tip)
    : {};
  const note = !s.material
    ? fromPrompt.material === false
      ? "（用户提示词要求白膜/不要材质 → 禁止 material-pass）"
      : "（材质档未启用 → 禁止 material-pass）"
    : "";
  return `【本案阶段=${pipelineStagesLabel(s)}】${note}未启用档跳过，禁止写对应 SCULPT_PASS。`;
}

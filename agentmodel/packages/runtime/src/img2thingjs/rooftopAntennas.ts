/**
 * Rooftop antenna layout: LLM vision → normalized UV → roof-local devices JSON.
 * Preview-only enhancement (not a workflow pass).
 */

import fs from "node:fs";
import path from "node:path";
import OpenAI from "openai";
import type { LlmConfig } from "../types";
import { caseDir } from "./service";

export const ROOFTOP_ANTENNAS_SCHEMA = "img2thingjs.rooftop-antennas.v1" as const;

export type RooftopAntennaDevice = {
  id: string;
  /** Roof-local meters from roof centre (X right, Z forward/+Z). */
  x: number;
  z: number;
  /** Degrees, 0 = north (-Z), clockwise looking down. */
  azimuth: number;
  /** Mechanical tilt degrees 0–15. */
  tilt: number;
  source: "vision" | "manual" | "rule" | "inferred";
  /** Optional image UV [0,1] used for debug. */
  u?: number;
  v?: number;
  confidence?: number;
};

export type RooftopAntennasDoc = {
  schema: typeof ROOFTOP_ANTENNAS_SCHEMA;
  case: string;
  updatedAt: string;
  image?: string;
  roof?: {
    width: number;
    depth: number;
    centerX: number;
    centerZ: number;
    roofY: number;
  };
  devices: RooftopAntennaDevice[];
  notes?: string;
};

export type RoofMeta = {
  width: number;
  depth: number;
  centerX?: number;
  centerZ?: number;
  roofY?: number;
};

const ANALYZE_SYSTEM = `You analyze rooftop photos of cellular base stations / panel antennas.
Return ONLY a JSON object (no markdown) with this shape:
{
  "devices": [
    {
      "u": 0.0-1.0,
      "v": 0.0-1.0,
      "azimuth": 0-359,
      "tilt": 0-15,
      "confidence": 0-1
    }
  ],
  "notes": "short Chinese note"
}

Coordinate system for the PHOTO (not world):
- u=0 left edge of the visible roof deck, u=1 right edge
- v=0 near/bottom edge of the roof in the image, v=1 far/top edge
- Place each visible panel antenna / RRU mast at its base center on the roof surface
- Ignore HVAC units, rails, doors, ladders unless they are clearly antenna masts
- azimuth: 0=away from camera toward far roof edge; increase clockwise when looking down at roof
- If unsure of azimuth, use 0; if unsure of tilt, use 6
- Return 1–8 devices; if none visible, return empty devices array`;

function extractJsonObject(text: string): string {
  const trimmed = text.trim();
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fence ? fence[1].trim() : trimmed;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("响应中无 JSON 对象");
  return body.slice(start, end + 1);
}

function finite(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function uvToRoofLocal(
  u: number,
  v: number,
  roof: RoofMeta,
): { x: number; z: number } {
  const uu = clamp(u, 0, 1);
  const vv = clamp(v, 0, 1);
  const inset = 0.08;
  const u2 = inset + uu * (1 - 2 * inset);
  const v2 = inset + vv * (1 - 2 * inset);
  return {
    x: (u2 - 0.5) * roof.width,
    z: (v2 - 0.5) * roof.depth,
  };
}

export function ruleFallbackDevices(roof: RoofMeta): RooftopAntennaDevice[] {
  const inset = Math.min(1.8, roof.width * 0.12, roof.depth * 0.12);
  const x = Math.max(0.5, roof.width / 2 - inset);
  const z = Math.max(0.5, roof.depth / 2 - inset);
  return [
    { id: "A-01", x: -x, z, azimuth: 240, tilt: 6, source: "rule" },
    { id: "A-02", x, z, azimuth: 120, tilt: 6, source: "rule" },
    { id: "A-03", x: 0, z: -z, azimuth: 0, tilt: 6, source: "rule" },
  ];
}

export function normalizeDevices(
  raw: unknown[],
  roof: RoofMeta,
  source: RooftopAntennaDevice["source"] = "vision",
): RooftopAntennaDevice[] {
  const out: RooftopAntennaDevice[] = [];
  for (let i = 0; i < raw.length && out.length < 12; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    let x: number;
    let z: number;
    let u: number | undefined;
    let v: number | undefined;
    if (finite(o.x) && finite(o.z)) {
      x = o.x;
      z = o.z;
    } else if (finite(o.u) && finite(o.v)) {
      u = o.u;
      v = o.v;
      ({ x, z } = uvToRoofLocal(o.u, o.v, roof));
    } else {
      continue;
    }
    const halfW = roof.width / 2 - 0.6;
    const halfD = roof.depth / 2 - 0.6;
    x = clamp(x, -halfW, halfW);
    z = clamp(z, -halfD, halfD);
    const azimuth = finite(o.azimuth)
      ? ((Math.round(o.azimuth) % 360) + 360) % 360
      : 0;
    const tilt = finite(o.tilt) ? clamp(o.tilt, 0, 15) : 6;
    const id =
      typeof o.id === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,23}$/.test(o.id)
        ? o.id
        : `A-${String(out.length + 1).padStart(2, "0")}`;
    out.push({
      id,
      x: Math.round(x * 100) / 100,
      z: Math.round(z * 100) / 100,
      azimuth,
      tilt,
      source,
      ...(u != null ? { u, v } : {}),
      ...(finite(o.confidence) ? { confidence: clamp(o.confidence, 0, 1) } : {}),
    });
  }
  // Deduplicate ids
  const seen = new Set<string>();
  return out.map((d, i) => {
    let id = d.id;
    if (seen.has(id)) id = `A-${String(i + 1).padStart(2, "0")}`;
    seen.add(id);
    return { ...d, id };
  });
}

export async function analyzeRooftopAntennasWithLlm(params: {
  llm: LlmConfig;
  caseName: string;
  imageDataUrl: string;
  roof: RoofMeta;
}): Promise<RooftopAntennasDoc> {
  if (!params.llm?.apiKey || !params.llm?.model) {
    throw new Error("需要 LLM（apiKey + model）才能分析楼顶基站图");
  }
  if (!params.imageDataUrl?.startsWith("data:image/")) {
    throw new Error("图片须为 data:image/* URL");
  }
  if (!(params.roof.width > 1) || !(params.roof.depth > 1)) {
    throw new Error("屋顶尺寸无效");
  }

  const client = new OpenAI({
    apiKey: params.llm.apiKey,
    baseURL: params.llm.baseURL,
  });

  const resp = await client.chat.completions.create({
    model: params.llm.model,
    temperature: 0.2,
    messages: [
      { role: "system", content: ANALYZE_SYSTEM },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: [
              `Case: ${params.caseName}`,
              `Roof deck size (metres): width=${params.roof.width.toFixed(2)}, depth=${params.roof.depth.toFixed(2)}`,
              "Find panel antennas / masts on the rooftop and return JSON only.",
            ].join("\n"),
          },
          {
            type: "image_url",
            image_url: { url: params.imageDataUrl, detail: "high" },
          },
        ],
      },
    ],
  });

  const text = resp.choices[0]?.message?.content?.trim() || "";
  let parsed: { devices?: unknown[]; notes?: string };
  try {
    parsed = JSON.parse(extractJsonObject(text)) as typeof parsed;
  } catch {
    throw new Error(`LLM 返回非 JSON：${text.slice(0, 400)}`);
  }

  let devices = normalizeDevices(
    Array.isArray(parsed.devices) ? parsed.devices : [],
    params.roof,
    "vision",
  );
  let notes =
    typeof parsed.notes === "string" ? parsed.notes.slice(0, 500) : undefined;
  if (!devices.length) {
    devices = ruleFallbackDevices(params.roof);
    notes = `${notes || ""}（未识别到天线，已用规则三点兜底）`.trim();
  }

  return {
    schema: ROOFTOP_ANTENNAS_SCHEMA,
    case: params.caseName,
    updatedAt: new Date().toISOString(),
    roof: {
      width: params.roof.width,
      depth: params.roof.depth,
      centerX: params.roof.centerX ?? 0,
      centerZ: params.roof.centerZ ?? 0,
      roofY: params.roof.roofY ?? 0,
    },
    devices,
    notes,
  };
}

export function saveRooftopAntennasDoc(params: {
  root: string;
  userId: string;
  caseName: string;
  doc: RooftopAntennasDoc;
  imageDataUrl?: string;
}): { jsonRel: string; imageRel?: string } {
  const dir = caseDir(params.root, params.caseName, params.userId);
  if (!fs.existsSync(dir)) throw new Error(`case 不存在: ${params.caseName}`);
  const assets = path.join(dir, "assets");
  fs.mkdirSync(assets, { recursive: true });

  let imageRel: string | undefined;
  if (params.imageDataUrl?.startsWith("data:image/")) {
    const m = params.imageDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (!m) throw new Error("图片 data URL 无效");
    const mime = m[1].toLowerCase();
    const ext =
      mime.includes("jpeg") || mime.includes("jpg")
        ? ".jpg"
        : mime.includes("webp")
          ? ".webp"
          : ".png";
    const buf = Buffer.from(m[2], "base64");
    if (buf.length < 32) throw new Error("图片过小");
    if (buf.length > 20 * 1024 * 1024) throw new Error("图片不能超过 20MB");
    const fileName = `rooftop_stations${ext}`;
    fs.writeFileSync(path.join(assets, fileName), buf);
    imageRel = `assets/${fileName}`;
  }

  const doc: RooftopAntennasDoc = {
    ...params.doc,
    schema: ROOFTOP_ANTENNAS_SCHEMA,
    case: params.caseName,
    updatedAt: new Date().toISOString(),
    image: imageRel || params.doc.image,
  };
  const jsonPath = path.join(dir, "rooftop-antennas.json");
  fs.writeFileSync(jsonPath, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
  return { jsonRel: "rooftop-antennas.json", imageRel: doc.image };
}

import { createHmac, createHash, timingSafeEqual } from "node:crypto";
import {
  applySchedulerLlmPayload,
  readWorkerLlmOverlay,
} from "@/lib/opc/workerLlm";
import { getSchedulerEnv } from "@/lib/opc/schedulerClient";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function sha256Hex(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

function verifySchedulerSig(params: {
  secret: string;
  timestamp: string;
  bodySha: string;
  signature: string;
  rawBody: string;
}): boolean {
  const ts = Number(params.timestamp);
  if (!Number.isFinite(ts)) return false;
  if (Math.abs(Date.now() - ts) > 5 * 60_000) return false;
  if (sha256Hex(params.rawBody) !== params.bodySha) return false;
  const expect = createHmac("sha256", params.secret)
    .update(`${params.timestamp}.${params.bodySha}`, "utf8")
    .digest("hex");
  const a = Buffer.from(expect);
  const b = Buffer.from(params.signature);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Scheduler → Worker: push per-machine LLM overlay (signed).
 * Body: { llm: { baseURL, apiKey, model, updatedAt } | null }
 */
export async function POST(req: Request) {
  try {
    const env = getSchedulerEnv();
    if (!env) {
      return Response.json(
        { error: "本机未配置 SCHEDULER / WORKER_SHARED_SECRET" },
        { status: 503 },
      );
    }

    const rawBody = await req.text();
    const timestamp = req.headers.get("x-scheduler-timestamp") || "";
    const bodySha = req.headers.get("x-scheduler-body-sha") || "";
    const signature = req.headers.get("x-scheduler-signature") || "";
    if (
      !verifySchedulerSig({
        secret: env.sharedSecret,
        timestamp,
        bodySha,
        signature,
        rawBody,
      })
    ) {
      return Response.json({ error: "scheduler 签名无效" }, { status: 401 });
    }

    let body: { llm?: unknown } = {};
    try {
      body = JSON.parse(rawBody || "{}") as { llm?: unknown };
    } catch {
      return Response.json({ error: "JSON 无效" }, { status: 400 });
    }

    applySchedulerLlmPayload(body.llm === undefined ? null : body.llm);
    const saved = readWorkerLlmOverlay();
    return Response.json({
      ok: true,
      llm: saved
        ? {
            baseURL: saved.baseURL || "",
            model: saved.model || "",
            hasApiKey: Boolean(saved.apiKey),
            updatedAt: saved.updatedAt || null,
          }
        : null,
    });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

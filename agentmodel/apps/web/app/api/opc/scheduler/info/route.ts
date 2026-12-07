import os from "node:os";
import path from "node:path";
import { createHmac, createHash, timingSafeEqual } from "node:crypto";
import { getOpcConfig } from "@/lib/opc/config";
import {
  getSchedulerEnv,
  measureCpuPercent,
  measureMemPercent,
} from "@/lib/opc/schedulerClient";
import { isClientMode } from "@/lib/agentRoot";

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

function redactOrigin(raw: string): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  try {
    const u = new URL(s);
    return `${u.protocol}//${u.host}`;
  } catch {
    return s.slice(0, 80);
  }
}

/**
 * Scheduler → Worker: non-secret server config for admin employee detail.
 */
export async function GET(req: Request) {
  try {
    const env = getSchedulerEnv();
    if (!env) {
      return Response.json(
        { error: "本机未配置 SCHEDULER / WORKER_SHARED_SECRET" },
        { status: 503 },
      );
    }

    const timestamp = req.headers.get("x-scheduler-timestamp") || "";
    const bodySha = req.headers.get("x-scheduler-body-sha") || "";
    const signature = req.headers.get("x-scheduler-signature") || "";
    if (
      !verifySchedulerSig({
        secret: env.sharedSecret,
        timestamp,
        bodySha,
        signature,
        rawBody: "",
      })
    ) {
      return Response.json({ error: "scheduler 签名无效" }, { status: 401 });
    }

    const opc = getOpcConfig();
    const blenderPath = String(process.env.BLENDER_PATH || "").trim();
    const mem = process.memoryUsage();
    // Two quick samples so detail panel gets a real % even on first open
    measureCpuPercent();
    await new Promise((r) => setTimeout(r, 120));
    const cpuPct = measureCpuPercent();
    const memPct = measureMemPercent();

    return Response.json({
      ok: true,
      time: new Date().toISOString(),
      worker: {
        id: env.workerId,
        baseUrl: env.workerBaseUrl,
        capacity: env.capacity,
        label: String(process.env.WORKER_LABEL || "").trim() || null,
      },
      schedulerOrigin: redactOrigin(env.schedulerOrigin),
      service: {
        name: opc.serviceName || "modeling-service",
        opcConfigured: opc.enabled,
        opcOrigin: redactOrigin(opc.opcOrigin || ""),
        clientMode: isClientMode(),
      },
      runtime: {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        uptimeSec: Math.round(process.uptime()),
        hostname: os.hostname(),
        cpuCount: os.cpus()?.length || 0,
        cpuPct: cpuPct != null ? cpuPct : null,
        memPct: memPct != null ? memPct : null,
        freememMb: Math.round(os.freemem() / (1024 * 1024)),
        totalmemMb: Math.round(os.totalmem() / (1024 * 1024)),
        rssMb: Math.round(mem.rss / (1024 * 1024)),
      },
      tools: {
        blenderConfigured: Boolean(blenderPath),
        blenderBin: blenderPath ? path.basename(blenderPath) : null,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: message }, { status: 500 });
  }
}

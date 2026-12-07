import fs from "node:fs";
import path from "node:path";
import { createHmac, createHash, timingSafeEqual } from "node:crypto";
import { caseDir } from "@agent/runtime";
import { resolveAgentRoot } from "@/lib/agentRoot";
import { getBinding } from "@/lib/opc/bindings";
import { getSchedulerEnv } from "@/lib/opc/schedulerClient";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function img2Root(): string {
  return (
    process.env.IMG2THINGJS_ROOT?.trim() ||
    path.join(resolveAgentRoot(), "projects", "img2thingjs")
  );
}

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

/** Prefer latest stage preview shot for office monitor thumbnails. */
function resolveStageScreenshot(caseRoot: string): string | null {
  const candidates = [
    path.join(caseRoot, "renders", "blender-preview.png"),
    path.join(caseRoot, "renders", "review-corner-front-right.png"),
    path.join(caseRoot, "renders", "review-top.png"),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).size > 200) return p;
    } catch {
      /* ignore */
    }
  }
  return null;
}

/**
 * Scheduler → Worker: latest stage screenshot for a busy OPC task.
 * Auth: same HMAC as accept (empty body for GET).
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
    const rawBody = "";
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

    const url = new URL(req.url);
    const taskId = String(url.searchParams.get("taskId") || "").trim();
    if (!taskId) {
      return Response.json({ error: "缺少 taskId" }, { status: 400 });
    }

    const binding = getBinding(taskId);
    if (!binding) {
      return Response.json({ error: "未找到任务绑定" }, { status: 404 });
    }

    const caseRoot = caseDir(img2Root(), binding.caseName, binding.localUserId);
    const shot = resolveStageScreenshot(caseRoot);
    if (!shot) {
      return Response.json({ error: "暂无阶段截图" }, { status: 404 });
    }

    const buf = fs.readFileSync(shot);
    const mtime = fs.statSync(shot).mtimeMs;
    return new Response(buf, {
      status: 200,
      headers: {
        "Content-Type": "image/png",
        "Content-Length": String(buf.length),
        "Cache-Control": "private, max-age=8",
        ETag: `"${Math.round(mtime)}-${buf.length}"`,
        "X-Stage-Preview": path.basename(shot),
        "X-Opc-Case": binding.caseName,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: message }, { status: 500 });
  }
}

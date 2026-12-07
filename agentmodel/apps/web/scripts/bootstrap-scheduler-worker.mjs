/**
 * Plain-Node register + heartbeat for AGENTfather.
 * Used by dual-server so Linux `next dev` instrumentation webpack
 * cannot block worker online / accept capacity.
 */
import { createHmac, createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
// Node 18.15+/20+: fs.statfsSync for disk capacity

function trimOrigin(raw) {
  return String(raw || "").trim().replace(/\/+$/, "");
}

/** @type {{ idle: number, total: number } | null} */
let prevCpuSnap = null;

function readCpuSnap() {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

/** Host CPU busy % since last sample (null on first call). */
function measureCpuPercent() {
  const cur = readCpuSnap();
  if (!prevCpuSnap || cur.total <= prevCpuSnap.total) {
    prevCpuSnap = cur;
    return null;
  }
  const dTotal = cur.total - prevCpuSnap.total;
  const dIdle = cur.idle - prevCpuSnap.idle;
  prevCpuSnap = cur;
  if (dTotal <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round(100 * (1 - dIdle / dTotal))));
}

/** Host RAM used % + absolute bytes for Father admin cards. */
function measureMemStats() {
  const total = os.totalmem();
  if (!total || !Number.isFinite(total) || total <= 0) return null;
  const used = Math.max(0, total - os.freemem());
  return {
    memPct: Math.max(0, Math.min(100, Math.round((100 * used) / total))),
    memTotalBytes: Math.round(total),
    memUsedBytes: Math.round(used),
  };
}

/** Host disk (root mount) capacity for Father admin cards. */
function measureDiskStats(mountPath = "/") {
  try {
    if (typeof fs.statfsSync !== "function") return null;
    const s = fs.statfsSync(mountPath);
    const bsize = Number(s.bsize) || 0;
    const blocks = Number(s.blocks) || 0;
    const bavail = Number(s.bavail) || 0;
    if (!(bsize > 0) || !(blocks > 0)) return null;
    const total = blocks * bsize;
    const free = Math.max(0, bavail * bsize);
    const used = Math.max(0, total - free);
    return {
      diskPct: Math.max(0, Math.min(100, Math.round((100 * used) / total))),
      diskTotalBytes: Math.round(total),
      diskUsedBytes: Math.round(used),
      diskFreeBytes: Math.round(free),
    };
  } catch {
    return null;
  }
}

function getEnv() {
  const schedulerOrigin = trimOrigin(process.env.SCHEDULER_ORIGIN || "");
  const sharedSecret = String(process.env.WORKER_SHARED_SECRET || "").trim();
  const workerBaseUrl = trimOrigin(
    process.env.WORKER_BASE_URL ||
      process.env.SERVICE_ORIGIN ||
      process.env.OPC_SERVICE_ORIGIN ||
      "",
  );
  if (!schedulerOrigin || sharedSecret.length < 16 || !workerBaseUrl) {
    return null;
  }
  const workerId =
    String(process.env.WORKER_ID || "").trim() ||
    `worker-${randomBytes(4).toString("hex")}`;
  const capacity = Math.max(
    1,
    Math.min(8, Number(process.env.WORKER_CAPACITY || 1) || 1),
  );
  return { schedulerOrigin, sharedSecret, workerBaseUrl, workerId, capacity };
}

function sign(secret, body) {
  const timestamp = String(Date.now());
  const bodySha = createHash("sha256").update(body).digest("hex");
  const signature = createHmac("sha256", secret)
    .update(`${timestamp}.${bodySha}`, "utf8")
    .digest("hex");
  return { timestamp, bodySha, signature };
}

function resolveAgentRoot() {
  const fromEnv = String(process.env.SKILLAGENT_ROOT || "").trim();
  if (fromEnv) return path.resolve(fromEnv);
  // scripts/ → apps/web → repo root
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "../../..");
}

/** Persist Father llm overlay from register/heartbeat response. */
function writeWorkerLlmOverlay(llm) {
  const file = path.join(resolveAgentRoot(), "data", "worker-llm.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!llm || typeof llm !== "object") {
    try {
      fs.unlinkSync(file);
    } catch {
      /* ignore */
    }
    return;
  }
  const next = {
    baseURL: String(llm.baseURL || "").trim() || undefined,
    apiKey: String(llm.apiKey || "").trim() || undefined,
    model: String(llm.model || "").trim() || undefined,
    updatedAt: llm.updatedAt || new Date().toISOString(),
  };
  if (!next.baseURL && !next.apiKey && !next.model) {
    try {
      fs.unlinkSync(file);
    } catch {
      /* ignore */
    }
    return;
  }
  fs.writeFileSync(file, JSON.stringify(next, null, 2), "utf8");
}

async function post(env, pathName, json) {
  const bodyBuf = Buffer.from(JSON.stringify(json), "utf8");
  const sig = sign(env.sharedSecret, bodyBuf);
  const res = await fetch(new URL(pathName, env.schedulerOrigin), {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
    headers: {
      "Content-Type": "application/json",
      "x-worker-id": env.workerId,
      "x-scheduler-timestamp": sig.timestamp,
      "x-scheduler-body-sha": sig.bodySha,
      "x-scheduler-signature": sig.signature,
    },
    body: bodyBuf,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`${pathName} ${res.status} ${text.slice(0, 160)}`);
  }
  try {
    const data = await res.json();
    if (data && Object.prototype.hasOwnProperty.call(data, "llm")) {
      writeWorkerLlmOverlay(data.llm);
    }
  } catch {
    /* ignore malformed body */
  }
}

export function ensureSchedulerWorker() {
  const disabled = String(process.env.MODELING_QUEUE_DISABLED || "")
    .trim()
    .toLowerCase();
  if (
    disabled === "1" ||
    disabled === "true" ||
    disabled === "yes" ||
    disabled === "on" ||
    String(process.env.SCHEDULER_DISABLED || "")
      .trim()
      .toLowerCase() === "1"
  ) {
    console.log("[scheduler-bootstrap] skipped (local: scheduler disabled)");
    return;
  }
  const env = getEnv();
  if (!env) {
    console.log("[scheduler-bootstrap] skipped (no SCHEDULER_ORIGIN env)");
    return;
  }
  if (globalThis.__agentSchedulerHeartbeat) return;
  globalThis.__agentSchedulerRunning = globalThis.__agentSchedulerRunning ?? 0;

  const tick = async () => {
    try {
      await post(env, "/api/workers/register", {
        workerId: env.workerId,
        baseUrl: env.workerBaseUrl,
        capacity: env.capacity,
        label: process.env.WORKER_LABEL || undefined,
      });
      // Warm first sample so this heartbeat already carries a %
      if (!prevCpuSnap) {
        measureCpuPercent();
        await new Promise((r) => setTimeout(r, 200));
      }
      const cpuPct = measureCpuPercent();
      const mem = measureMemStats();
      const disk = measureDiskStats("/");
      const taskTokens = globalThis.__agentSchedulerTaskTokens
        ? [...globalThis.__agentSchedulerTaskTokens.values()].filter(
            (x) => x && x.tokensUsed > 0,
          )
        : [];
      await post(env, "/api/workers/heartbeat", {
        running: globalThis.__agentSchedulerRunning ?? 0,
        capacity: env.capacity,
        ...(cpuPct != null ? { cpuPct } : {}),
        ...(mem
          ? {
              memPct: mem.memPct,
              memTotalBytes: mem.memTotalBytes,
              memUsedBytes: mem.memUsedBytes,
            }
          : {}),
        ...(disk
          ? {
              diskPct: disk.diskPct,
              diskTotalBytes: disk.diskTotalBytes,
              diskUsedBytes: disk.diskUsedBytes,
              diskFreeBytes: disk.diskFreeBytes,
            }
          : {}),
        ...(taskTokens.length ? { taskTokens } : {}),
      });
    } catch (err) {
      console.warn(
        "[scheduler-bootstrap]",
        err instanceof Error ? err.message : err,
      );
    }
  };
  void tick();
  globalThis.__agentSchedulerHeartbeat = setInterval(() => void tick(), 15_000);
  console.log(
    `[scheduler-bootstrap] ${env.workerId} → ${env.schedulerOrigin}`,
  );
}

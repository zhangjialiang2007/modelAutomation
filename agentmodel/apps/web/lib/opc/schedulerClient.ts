import { createHmac, createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";

export type SchedulerEnv = {
  schedulerOrigin: string;
  sharedSecret: string;
  workerBaseUrl: string;
  workerId: string;
  capacity: number;
};

type CpuSnap = { idle: number; total: number };
let prevCpuSnap: CpuSnap | null = null;

function readCpuSnap(): CpuSnap {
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
export function measureCpuPercent(): number | null {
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

/** Host RAM used % (1 - freemem/totalmem). */
export function measureMemPercent(): number | null {
  return measureMemStats()?.memPct ?? null;
}

/** Host RAM absolute size + used % for Father admin cards. */
export function measureMemStats(): {
  memPct: number;
  memTotalBytes: number;
  memUsedBytes: number;
} | null {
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
export function measureDiskStats(mountPath = "/"): {
  diskPct: number;
  diskTotalBytes: number;
  diskUsedBytes: number;
  diskFreeBytes: number;
} | null {
  try {
    const statfs = (
      fs as typeof fs & {
        statfsSync?: (path: string) => {
          bsize: number;
          blocks: number;
          bavail: number;
          bfree: number;
        };
      }
    ).statfsSync;
    if (typeof statfs !== "function") return null;
    const s = statfs(mountPath);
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

function trimOrigin(raw: string): string {
  return String(raw || "").trim().replace(/\/+$/, "");
}

export function getSchedulerEnv(): SchedulerEnv | null {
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

function sha256Hex(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sign(secret: string, body: Buffer | string) {
  const timestamp = String(Date.now());
  const bodySha = sha256Hex(typeof body === "string" ? body : body);
  const signature = createHmac("sha256", secret)
    .update(`${timestamp}.${bodySha}`, "utf8")
    .digest("hex");
  return { timestamp, bodySha, signature };
}

/** Signed POST/GET to Father scheduler (Worker → Father). */
export async function schedulerFetch(
  env: SchedulerEnv,
  pathName: string,
  init: {
    method?: string;
    json?: unknown;
    body?: Buffer;
    contentType?: string;
    idempotencyKey?: string;
    workerId?: string;
    headers?: Record<string, string>;
    timeoutMs?: number;
  },
): Promise<Response> {
  const bodyBuf =
    init.body ||
    Buffer.from(init.json != null ? JSON.stringify(init.json) : "", "utf8");
  const sig = sign(env.sharedSecret, bodyBuf);
  const headers: Record<string, string> = {
    "x-worker-id": init.workerId || env.workerId,
    "x-scheduler-timestamp": sig.timestamp,
    "x-scheduler-body-sha": sig.bodySha,
    "x-scheduler-signature": sig.signature,
    ...(init.headers || {}),
  };
  if (init.contentType) headers["Content-Type"] = init.contentType;
  else if (init.json != null) headers["Content-Type"] = "application/json";
  if (init.idempotencyKey) {
    headers["x-opc-idempotency-key"] = init.idempotencyKey;
  }
  return fetch(new URL(pathName, env.schedulerOrigin), {
    method: init.method || "POST",
    redirect: "error",
    signal: AbortSignal.timeout(init.timeoutMs ?? 30_000),
    headers,
    body: bodyBuf.length ? new Uint8Array(bodyBuf) : undefined,
  });
}

/** Pull one draft file from Father (signed GET, empty body). */
export async function fetchSchedulerDraftAsset(params: {
  env: SchedulerEnv;
  taskId: string;
  kind: "references" | "cad";
  filename: string;
}): Promise<Buffer> {
  const { env, taskId, kind, filename } = params;
  const safeName = String(filename || "").trim();
  if (!safeName || safeName.includes("/") || safeName.includes("\\") || safeName.includes("..")) {
    throw new Error(`非法草稿文件名: ${filename}`);
  }
  const pathName = `/api/worker/drafts/${encodeURIComponent(taskId)}/${kind}/${encodeURIComponent(safeName)}`;
  const res = await schedulerFetch(env, pathName, {
    method: "GET",
    timeoutMs: 120_000,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `拉取草稿 ${kind}/${safeName} 失败: HTTP ${res.status} ${text.slice(0, 200)}`,
    );
  }
  const ab = await res.arrayBuffer();
  const buf = Buffer.from(ab);
  if (!buf.length) {
    throw new Error(`拉取草稿 ${kind}/${safeName} 失败: 空文件`);
  }
  return buf;
}

async function mergeLlmFromSchedulerResponse(res: Response): Promise<void> {
  try {
    const data = (await res.clone().json()) as { llm?: unknown };
    if (!("llm" in (data || {}))) return;
    const { applySchedulerLlmPayload } = await import("@/lib/opc/workerLlm");
    applySchedulerLlmPayload(data.llm ?? null);
  } catch {
    /* ignore malformed / empty body */
  }
}

export async function registerWithScheduler(env: SchedulerEnv): Promise<void> {
  const res = await schedulerFetch(env, "/api/workers/register", {
    json: {
      workerId: env.workerId,
      baseUrl: env.workerBaseUrl,
      capacity: env.capacity,
      label: process.env.WORKER_LABEL || undefined,
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`scheduler register failed: ${res.status} ${text.slice(0, 200)}`);
  }
  await mergeLlmFromSchedulerResponse(res);
}

export async function heartbeatScheduler(
  env: SchedulerEnv,
  running: number,
  activeTaskIds: string[] = [],
  taskTokens: TaskTokenSnapshot[] = listSchedulerTaskTokens(),
): Promise<void> {
  const cpuPct = measureCpuPercent();
  const mem = measureMemStats();
  const disk = measureDiskStats("/");
  const res = await schedulerFetch(env, "/api/workers/heartbeat", {
    json: {
      running,
      capacity: env.capacity,
      activeTaskIds,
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
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`scheduler heartbeat failed: ${res.status} ${text.slice(0, 200)}`);
  }
  await mergeLlmFromSchedulerResponse(res);
}

export async function releaseSchedulerSlot(
  env: SchedulerEnv,
  taskId: string,
  status: "done" | "error" | "cancelled" = "done",
): Promise<void> {
  await schedulerFetch(env, "/api/workers/release", {
    json: { taskId, status },
  });
}

/** Upload stage preview PNG to Father for employee performance showcase. */
export async function uploadSchedulerPortfolio(params: {
  env: SchedulerEnv;
  taskId: string;
  image: Buffer;
  taskTitle?: string;
  caseName?: string;
}): Promise<boolean> {
  const { env, taskId, image, taskTitle, caseName } = params;
  if (!image?.length) return false;
  const headersExtra: Record<string, string> = {
    "x-opc-task-id": taskId,
  };
  // Headers must be ASCII — percent-encode CJK titles.
  if (taskTitle) {
    headersExtra["x-opc-task-title"] = encodeURIComponent(taskTitle.slice(0, 120));
  }
  if (caseName) {
    headersExtra["x-opc-case-name"] = encodeURIComponent(caseName.slice(0, 120));
  }
  const res = await schedulerFetch(env, "/api/workers/portfolio", {
    body: image,
    contentType: "image/png",
    headers: headersExtra,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `scheduler portfolio failed: ${res.status} ${text.slice(0, 200)}`,
    );
  }
  return true;
}

/** Archive latest deliverable GLB to Father usage history. */
export async function uploadSchedulerUsageGlb(params: {
  env: SchedulerEnv;
  taskId: string;
  glb: Buffer;
  taskTitle?: string;
  caseName?: string;
}): Promise<boolean> {
  const { env, taskId, glb, taskTitle, caseName } = params;
  if (!glb?.length) return false;
  const headersExtra: Record<string, string> = {
    "x-opc-task-id": taskId,
  };
  if (taskTitle) {
    headersExtra["x-opc-task-title"] = encodeURIComponent(taskTitle.slice(0, 120));
  }
  if (caseName) {
    headersExtra["x-opc-case-name"] = encodeURIComponent(caseName.slice(0, 120));
  }
  const res = await schedulerFetch(env, "/api/workers/usage-glb", {
    body: glb,
    contentType: "model/gltf-binary",
    headers: headersExtra,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `scheduler usage-glb failed: ${res.status} ${text.slice(0, 200)}`,
    );
  }
  return true;
}

/** Send OPC multipart via scheduler proxy (scheduler re-signs to OPC). */
export async function proxyOpcMultipart(params: {
  env: SchedulerEnv;
  taskId: string;
  pathSuffix: "template-artifacts" | "template-completion";
  contentType: string;
  body: Buffer;
  idempotencyKey: string;
}): Promise<{ accepted: boolean }> {
  const { env, taskId, pathSuffix, contentType, body, idempotencyKey } = params;
  const res = await schedulerFetch(
    env,
    `/api/opc/proxy/${encodeURIComponent(taskId)}/${pathSuffix}`,
    {
      body,
      contentType,
      idempotencyKey,
    },
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`scheduler proxy failed: ${res.status} ${text.slice(0, 200)}`);
  }
  return (await res.json()) as { accepted: boolean };
}

export type TaskTokenSnapshot = {
  taskId: string;
  tokensUsed: number;
  promptTokens: number;
  completionTokens: number;
};

type PresenceEntry = {
  lastSeen: number;
  heldFrom: number;
  clientSeen: boolean;
};

declare global {
  // eslint-disable-next-line no-var
  var __agentSchedulerHeartbeat: ReturnType<typeof setInterval> | undefined;
  // eslint-disable-next-line no-var
  var __agentSchedulerPresenceTimer: ReturnType<typeof setInterval> | undefined;
  // eslint-disable-next-line no-var
  var __agentSchedulerRunning: number | undefined;
  // eslint-disable-next-line no-var
  var __agentSchedulerActiveTasks: Map<string, PresenceEntry> | undefined;
  // eslint-disable-next-line no-var
  var __agentSchedulerTaskTokens: Map<string, TaskTokenSnapshot> | undefined;
}

/** After browser has pinged presence: no ping within this window → treat tab closed. */
const CLIENT_PRESENCE_TTL_MS = 90_000;
/**
 * After accept/track but before first browser presence: do NOT release.
 * Covers config page / slow handoff / draft materialize — otherwise Father
 * sees release → queued → re-assign → assigning↔queued flip.
 */
const ACCEPT_GRACE_MS = 5 * 60_000;

function activeMap(): Map<string, PresenceEntry> {
  if (!globalThis.__agentSchedulerActiveTasks) {
    globalThis.__agentSchedulerActiveTasks = new Map();
  }
  return globalThis.__agentSchedulerActiveTasks;
}

function normalizePresenceEntry(
  raw: PresenceEntry | number | undefined,
): PresenceEntry | null {
  if (raw == null) return null;
  if (typeof raw === "number") {
    const t = raw;
    return { lastSeen: t, heldFrom: t, clientSeen: true };
  }
  return raw;
}

function tokenMap(): Map<string, TaskTokenSnapshot> {
  if (!globalThis.__agentSchedulerTaskTokens) {
    globalThis.__agentSchedulerTaskTokens = new Map();
  }
  return globalThis.__agentSchedulerTaskTokens;
}

export function listActiveSchedulerTaskIds(): string[] {
  return [...activeMap().keys()];
}

export function listSchedulerTaskTokens(): TaskTokenSnapshot[] {
  return [...tokenMap().values()].filter((x) => x.tokensUsed > 0);
}

/** Accumulate LLM tokens for an OPC task (monotonic). */
export function addSchedulerTaskTokens(
  taskId: string,
  delta: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  },
): TaskTokenSnapshot | null {
  const id = String(taskId || "").trim();
  if (!id) return null;
  const prompt = Math.max(0, Math.round(Number(delta.promptTokens) || 0));
  const completion = Math.max(
    0,
    Math.round(Number(delta.completionTokens) || 0),
  );
  let total = Math.max(0, Math.round(Number(delta.totalTokens) || 0));
  if (total <= 0) total = prompt + completion;
  if (total <= 0) return null;
  const prev = tokenMap().get(id);
  const next: TaskTokenSnapshot = {
    taskId: id,
    promptTokens: (prev?.promptTokens || 0) + prompt,
    completionTokens: (prev?.completionTokens || 0) + completion,
    tokensUsed: (prev?.tokensUsed || 0) + total,
  };
  tokenMap().set(id, next);
  return next;
}

let tokenPushTimer: ReturnType<typeof setTimeout> | null = null;

/** Debounced push so admin cards update before next heartbeat. */
export function pushSchedulerTaskTokensSoon(): void {
  if (tokenPushTimer) return;
  tokenPushTimer = setTimeout(() => {
    tokenPushTimer = null;
    const env = getSchedulerEnv();
    if (!env) return;
    const rows = listSchedulerTaskTokens();
    if (!rows.length) return;
    const ids = listActiveSchedulerTaskIds();
    void heartbeatScheduler(env, ids.length, ids, rows).catch(() => {});
  }, 1500);
}

/** Browser presence ping — marks clientSeen so short TTL applies. */
export function touchSchedulerTaskPresence(taskId: string): boolean {
  const id = String(taskId || "").trim();
  if (!id) return false;
  const map = activeMap();
  const prev = normalizePresenceEntry(map.get(id) as PresenceEntry | number | undefined);
  // 未 track 时禁止用 presence 凭空占座（配置页误 ping 会制造假持有 → 心跳/reap 抖动）
  if (!prev) return false;
  const now = Date.now();
  map.set(id, {
    lastSeen: now,
    heldFrom: prev.heldFrom || now,
    clientSeen: true,
  });
  globalThis.__agentSchedulerRunning = map.size;
  return true;
}

export function bumpSchedulerRunning(delta: number): void {
  const cur = globalThis.__agentSchedulerRunning ?? 0;
  globalThis.__agentSchedulerRunning = Math.max(0, cur + delta);
}

/** Mark task as held by this worker (accept). Grace until first browser ping. */
export function trackSchedulerTask(taskId: string): void {
  const id = String(taskId || "").trim();
  if (!id) return;
  const map = activeMap();
  const prev = normalizePresenceEntry(map.get(id) as PresenceEntry | number | undefined);
  const now = Date.now();
  map.set(id, {
    lastSeen: now,
    heldFrom: prev?.heldFrom || now,
    clientSeen: Boolean(prev?.clientSeen),
  });
  globalThis.__agentSchedulerRunning = map.size;
}

/** Drop local tracking only — do NOT tell Father (e.g. yield to waiting page). */
export function untrackSchedulerTaskLocal(taskId: string): boolean {
  const id = String(taskId || "").trim();
  if (!id) return false;
  const had = activeMap().delete(id);
  globalThis.__agentSchedulerRunning = activeMap().size;
  return had;
}

/**
 * Drop local tracking and notify scheduler (close tab / timeout / completion).
 * Idempotent.
 */
export async function leaveSchedulerTask(
  taskId: string,
  status: "done" | "error" | "cancelled" = "cancelled",
  reason = "",
): Promise<boolean> {
  const id = String(taskId || "").trim();
  if (!id) return false;
  const map = activeMap();
  const had = map.delete(id);
  globalThis.__agentSchedulerRunning = map.size;
  const env = getSchedulerEnv();
  if (!env) return had;
  try {
    console.warn(
      "[scheduler-worker] release",
      id,
      status,
      reason || "(no-reason)",
    );
    await releaseSchedulerSlot(env, id, status);
    return true;
  } catch (err) {
    console.warn(
      "[scheduler-worker] leave failed",
      err instanceof Error ? err.message : err,
    );
    return had;
  }
}

async function reapStaleClientPresence(): Promise<void> {
  const env = getSchedulerEnv();
  if (!env) return;
  const now = Date.now();
  const stale: string[] = [];
  for (const [taskId, raw] of activeMap()) {
    const entry = normalizePresenceEntry(raw as PresenceEntry | number);
    if (!entry) continue;
    if (!entry.clientSeen) {
      // Still in accept grace — keep heartbeat claiming the seat
      if (now - entry.heldFrom <= ACCEPT_GRACE_MS) continue;
      stale.push(taskId);
      continue;
    }
    if (now - entry.lastSeen > CLIENT_PRESENCE_TTL_MS) stale.push(taskId);
  }
  for (const taskId of stale) {
    await leaveSchedulerTask(
      taskId,
      "cancelled",
      "reap-stale-client-presence",
    );
  }
}

/** Idempotent: register + heartbeat loop when SCHEDULER_ORIGIN is set. */
export function ensureSchedulerWorker(): void {
  const env = getSchedulerEnv();
  if (!env) return;
  if (globalThis.__agentSchedulerHeartbeat) return;
  globalThis.__agentSchedulerRunning = globalThis.__agentSchedulerRunning ?? 0;

  const tick = async () => {
    try {
      await reapStaleClientPresence();
      await registerWithScheduler(env);
      const ids = listActiveSchedulerTaskIds();
      globalThis.__agentSchedulerRunning = ids.length;
      await heartbeatScheduler(env, ids.length, ids);
    } catch (err) {
      console.warn("[scheduler-worker]", err instanceof Error ? err.message : err);
    }
  };
  void tick();
  globalThis.__agentSchedulerHeartbeat = setInterval(() => void tick(), 15_000);
}

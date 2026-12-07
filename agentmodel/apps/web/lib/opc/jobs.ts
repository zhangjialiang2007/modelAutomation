import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { caseDir } from "@agent/runtime";
import { resolveAgentRoot } from "@/lib/agentRoot";
import { getDefaultLlmForUser, getRuntime } from "@/lib/runtime";
import {
  getBindingByCase,
  isOpcLocalUserId,
  type OpcLocalUserId,
  OPC_LOCAL_USER,
} from "./bindings";
import { noteCaseLlmUsage } from "./taskTokens";

export type OpcJobStatus = "queued" | "running" | "done" | "error" | "cancelled";

export type OpcJob = {
  id: string;
  taskId: string;
  caseName: string;
  localUserId: OpcLocalUserId;
  message: string;
  images?: string[];
  sessionId?: string;
  autoPipeline: boolean;
  llm?: {
    apiKey?: string;
    baseURL?: string;
    model?: string;
  };
  status: OpcJobStatus;
  statusLine: string;
  error?: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt?: string | null;
  finishedAt?: string | null;
};

type JobIndex = { byId: Record<string, OpcJob>; byCase: Record<string, string> };

declare global {
  // eslint-disable-next-line no-var
  var __opcJobsRuntime:
    | {
        aborts: Map<string, AbortController>;
        inflight: Map<string, Promise<void>>;
      }
    | undefined;
}

function jobsDir(): string {
  return path.join(resolveAgentRoot(), "data", "opc", "jobs");
}

function indexPath(): string {
  return path.join(jobsDir(), "index.json");
}

function readIndex(): JobIndex {
  const p = indexPath();
  if (!fs.existsSync(p)) return { byId: {}, byCase: {} };
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as JobIndex;
    if (!raw?.byId) return { byId: {}, byCase: {} };
    return {
      byId: raw.byId,
      byCase: raw.byCase || {},
    };
  } catch {
    return { byId: {}, byCase: {} };
  }
}

function writeIndex(index: JobIndex): void {
  fs.mkdirSync(jobsDir(), { recursive: true });
  const p = indexPath();
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(index, null, 2), "utf8");
  fs.renameSync(tmp, p);
}

function runtime() {
  if (!globalThis.__opcJobsRuntime) {
    globalThis.__opcJobsRuntime = {
      aborts: new Map(),
      inflight: new Map(),
    };
  }
  return globalThis.__opcJobsRuntime;
}

export function getJob(id: string): OpcJob | null {
  return readIndex().byId[id] || null;
}

export function getJobForCase(caseName: string): OpcJob | null {
  const index = readIndex();
  const id = index.byCase[caseName];
  if (!id) return null;
  return index.byId[id] || null;
}

function saveJob(job: OpcJob): OpcJob {
  const index = readIndex();
  const prev = index.byId[job.id];
  const next: OpcJob = {
    ...prev,
    ...job,
    updatedAt: new Date().toISOString(),
  };
  index.byId[next.id] = next;
  index.byCase[next.caseName] = next.id;
  writeIndex(index);
  return next;
}

export function listActiveJobs(): OpcJob[] {
  return Object.values(readIndex().byId).filter(
    (j) => j.status === "queued" || j.status === "running",
  );
}

export type StartOpcJobInput = {
  caseName: string;
  message: string;
  images?: string[];
  sessionId?: string;
  autoPipeline?: boolean;
  llm?: OpcJob["llm"];
  taskId?: string;
};

export function enqueueOpcJob(input: StartOpcJobInput): OpcJob {
  const caseName = String(input.caseName || "").trim();
  if (!caseName) throw new Error("缺少 caseName");
  const message = String(input.message || "").trim();
  if (!message) throw new Error("缺少 message");

  const binding = getBindingByCase(caseName);
  const taskId = String(input.taskId || binding?.taskId || "").trim();
  if (!taskId) throw new Error("未找到 OPC 任务绑定，请从 OPC 重新打开");

  const existing = getJobForCase(caseName);
  if (existing && (existing.status === "queued" || existing.status === "running")) {
    return existing;
  }

  const localUserId: OpcLocalUserId =
    binding && isOpcLocalUserId(binding.localUserId)
      ? binding.localUserId
      : OPC_LOCAL_USER;
  const now = new Date().toISOString();
  const images = (input.images || [])
    .filter((u) => typeof u === "string" && u.startsWith("data:image/"))
    .slice(0, 3);
  const job: OpcJob = {
    id: randomUUID(),
    taskId,
    caseName,
    localUserId,
    message,
    images: images.length ? images : undefined,
    sessionId: input.sessionId,
    autoPipeline: input.autoPipeline !== false,
    llm: input.llm,
    status: "queued",
    statusLine: "已排队，等待后台执行…",
    error: null,
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    finishedAt: null,
  };
  saveJob(job);
  void kickJob(job.id);
  return job;
}

export function cancelOpcJob(caseName: string): OpcJob | null {
  const job = getJobForCase(caseName);
  if (!job) return null;
  if (job.status !== "queued" && job.status !== "running") return job;
  const abort = runtime().aborts.get(job.id);
  abort?.abort();
  return saveJob({
    ...job,
    status: "cancelled",
    statusLine: "已取消",
    finishedAt: new Date().toISOString(),
  });
}

async function executeJob(jobId: string): Promise<void> {
  const job = getJob(jobId);
  if (!job) return;
  if (job.status !== "queued" && job.status !== "running") return;

  const rt = runtime();
  if (rt.inflight.has(jobId)) return;

  const abort = new AbortController();
  rt.aborts.set(jobId, abort);

  const run = (async () => {
    saveJob({
      ...job,
      status: "running",
      statusLine: "后台建模中…",
      startedAt: new Date().toISOString(),
      error: null,
    });

    const agent = getRuntime();
    const owner = job.localUserId || OPC_LOCAL_USER;
    const managed = getDefaultLlmForUser(owner);
    const llm = isOpcLocalUserId(owner)
      ? managed
      : {
          apiKey: job.llm?.apiKey || managed.apiKey,
          baseURL: job.llm?.baseURL || managed.baseURL,
          model: job.llm?.model || managed.model,
        };

    try {
      let sessionId = job.sessionId;
      for await (const event of agent.chat({
        message: job.message,
        sessionId,
        signal: abort.signal,
        llm,
        images: job.images?.map((url) => ({ url })),
        caseName: job.caseName,
        userId: job.localUserId || OPC_LOCAL_USER,
        autoPipeline: job.autoPipeline,
      })) {
        if (event.type === "usage") {
          noteCaseLlmUsage(job.caseName, event.usage, job.taskId);
        } else if (event.type === "session") {
          sessionId = event.sessionId;
          saveJob({
            ...getJob(jobId)!,
            sessionId,
            status: "running",
            statusLine: "后台建模中…",
          });
        } else if (event.type === "status") {
          saveJob({
            ...getJob(jobId)!,
            status: "running",
            statusLine: event.message.slice(0, 120),
          });
        } else if (event.type === "tool_call") {
          saveJob({
            ...getJob(jobId)!,
            status: "running",
            statusLine: `工具 ${event.name}`,
          });
        } else if (event.type === "error") {
          saveJob({
            ...getJob(jobId)!,
            status: "error",
            statusLine: event.message.slice(0, 80),
            error: event.message,
            finishedAt: new Date().toISOString(),
          });
          return;
        } else if (event.type === "done") {
          sessionId = event.sessionId || sessionId;
        }
      }

      if (abort.signal.aborted) {
        saveJob({
          ...getJob(jobId)!,
          status: "cancelled",
          statusLine: "已取消",
          finishedAt: new Date().toISOString(),
        });
        return;
      }

      // 材质完成由工作区自动 template-artifacts；看板 done 仍须预览页手动「提交到 OPC」
      const img2Root =
        process.env.IMG2THINGJS_ROOT?.trim() ||
        path.join(resolveAgentRoot(), "projects", "img2thingjs");
      const workGlb = path.join(
        caseDir(img2Root, job.caseName, job.localUserId),
        "exports",
        "model.glb",
      );
      const hasGlb = fs.existsSync(workGlb);
      saveJob({
        ...getJob(jobId)!,
        sessionId,
        status: "done",
        statusLine: hasGlb
          ? "建模完成 · 材质过关后自动回传产物；标完成请点「提交到 OPC」"
          : "建模结束但未找到 exports/model.glb",
        finishedAt: new Date().toISOString(),
        error: hasGlb ? null : "missing exports/model.glb at job end",
      });
    } catch (err) {
      if (abort.signal.aborted) {
        saveJob({
          ...getJob(jobId)!,
          status: "cancelled",
          statusLine: "已取消",
          finishedAt: new Date().toISOString(),
        });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      saveJob({
        ...getJob(jobId)!,
        status: "error",
        statusLine: `出错：${message.slice(0, 60)}`,
        error: message,
        finishedAt: new Date().toISOString(),
      });
    } finally {
      rt.aborts.delete(jobId);
      rt.inflight.delete(jobId);
    }
  })();

  rt.inflight.set(jobId, run);
  await run;
}

export function kickJob(jobId: string): void {
  const rt = runtime();
  if (rt.inflight.has(jobId)) return;
  void executeJob(jobId);
}

/**
 * OPC 已改回前台对话建模（关页即停）。
 * 启动时取消遗留的后台 job，不再 resume。
 */
export function resumeQueuedOpcJobs(): void {
  for (const job of Object.values(readIndex().byId)) {
    if (job.status === "queued" || job.status === "running") {
      const abort = runtime().aborts.get(job.id);
      abort?.abort();
      saveJob({
        ...job,
        status: "cancelled",
        statusLine: "已取消（OPC 不再后台连跑）",
        error: "opc background jobs disabled",
        finishedAt: new Date().toISOString(),
      });
    }
  }
}

declare global {
  // eslint-disable-next-line no-var
  var __opcJobsResumed: boolean | undefined;
}

export function ensureOpcJobsResumed(): void {
  if (globalThis.__opcJobsResumed) return;
  globalThis.__opcJobsResumed = true;
  resumeQueuedOpcJobs();
}

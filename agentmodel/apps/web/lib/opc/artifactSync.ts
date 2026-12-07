import fs from "node:fs";
import path from "node:path";
import { caseDir } from "@agent/runtime";
import { resolveAgentRoot } from "@/lib/agentRoot";
import { getOpcConfig, requireOpcConfig } from "./config";
import {
  getBinding,
  listBindings,
  patchBinding,
  type OpcBinding,
} from "./bindings";
import {
  encodeArtifactEvent,
  encodeCompletionEvent,
  sendArtifactEvent,
  sendCompletionEvent,
  sha256File,
  type EncodedArtifactEvent,
} from "./protocol";
import {
  ensureSchedulerWorker,
  getSchedulerEnv,
  leaveSchedulerTask,
  proxyOpcMultipart,
  uploadSchedulerPortfolio,
  uploadSchedulerUsageGlb,
} from "./schedulerClient";
import {
  isMaterialPipelineComplete,
  isPrematureAutoArtifactSync,
  MIN_DELIVERABLE_GLB_BYTES,
} from "./materialPipelineGate";

export {
  isMaterialPipelineComplete,
  isPrematureAutoArtifactSync,
  MIN_DELIVERABLE_GLB_BYTES,
} from "./materialPipelineGate";

function opcOutboundReady(): boolean {
  return getOpcConfig().enabled || Boolean(getSchedulerEnv());
}

async function deliverEncodedEvent(params: {
  taskId: string;
  mode: "artifacts" | "completion";
  event: EncodedArtifactEvent;
}): Promise<void> {
  const sched = getSchedulerEnv();
  if (sched) {
    await proxyOpcMultipart({
      env: sched,
      taskId: params.taskId,
      pathSuffix:
        params.mode === "completion"
          ? "template-completion"
          : "template-artifacts",
      contentType: params.event.contentType,
      body: params.event.body,
      idempotencyKey: params.event.key,
    });
    if (params.mode === "completion") {
      try {
        await leaveSchedulerTask(params.taskId, "done");
      } catch {
        /* proxy completion already releases; ignore duplex */
      }
    }
    return;
  }
  const cfg = requireOpcConfig();
  if (params.mode === "completion") {
    await sendCompletionEvent(params.taskId, params.event, cfg);
  } else {
    await sendArtifactEvent(params.taskId, params.event, cfg);
  }
}

type QueueMeta = {
  taskId: string;
  key: string;
  contentType: string;
  sha256: string;
  version: number;
  filename: string;
  /** artifacts=只传文件；completion=传文件并置任务 done */
  mode?: "artifacts" | "completion";
  createdAt: string;
  attempts: number;
  nextAttemptAt: string;
  lastError?: string | null;
};

/** Stable logical keys for final deliverables (not intermediate preview model.glb). */
const FINAL_GLB_KEY = "deliverable:final-glb";
const FINAL_PREVIEW_KEY = "deliverable:final-preview";

function queueDir(): string {
  return path.join(resolveAgentRoot(), "data", "opc", "sync-queue");
}

/** Windows 禁止路径含 `:`；队列 key 形如 artifact-sync:uuid 必须落盘安全化。 */
function queueFileBase(key: string): string {
  return String(key || "event")
    .replace(/:/g, "_")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 120) || "event";
}

function metaPath(key: string): string {
  return path.join(queueDir(), `${queueFileBase(key)}.json`);
}

function bodyPath(key: string): string {
  return path.join(queueDir(), `${queueFileBase(key)}.bin`);
}

function readMeta(file: string): QueueMeta | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as QueueMeta;
  } catch {
    return null;
  }
}

function writeMeta(meta: QueueMeta): void {
  fs.mkdirSync(queueDir(), { recursive: true });
  const p = metaPath(meta.key);
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), "utf8");
  fs.renameSync(tmp, p);
}

function persistEvent(
  taskId: string,
  version: number,
  sha256: string,
  filename: string,
  event: EncodedArtifactEvent,
  mode: "artifacts" | "completion" = "artifacts",
): QueueMeta {
  fs.mkdirSync(queueDir(), { recursive: true });
  fs.writeFileSync(bodyPath(event.key), event.body);
  const meta: QueueMeta = {
    taskId,
    key: event.key,
    contentType: event.contentType,
    sha256,
    version,
    filename,
    mode,
    createdAt: new Date().toISOString(),
    attempts: 0,
    nextAttemptAt: new Date().toISOString(),
    lastError: null,
  };
  writeMeta(meta);
  return meta;
}

function img2Root(): string {
  return (
    process.env.IMG2THINGJS_ROOT?.trim() ||
    path.join(resolveAgentRoot(), "projects", "img2thingjs")
  );
}

function caseExportsDir(binding: OpcBinding): string {
  return path.join(
    caseDir(img2Root(), binding.caseName, binding.localUserId),
    "exports",
  );
}

/** OPC 产出物显示名：优先任务标题，否则用 case 名。 */
export function deliverableBaseName(binding: OpcBinding): string {
  const raw = String(binding.taskTitle || binding.caseName || "model")
    .trim()
    .replace(/\.glb$/i, "");
  const cleaned = raw
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^\.+|\.+$/g, "")
    .slice(0, 80);
  return cleaned || "model";
}

export function deliverableFileName(binding: OpcBinding): string {
  return `${deliverableBaseName(binding)}.glb`;
}

export function deliverablePreviewFileName(binding: OpcBinding): string {
  return `${deliverableBaseName(binding)}-阶段截图.png`;
}

/** 最终阶段截图：优先 blender-preview，其次多角度 front。 */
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
 * 推送工作区 model.glb + 最终阶段截图到 OPC。
 * complete=true：template-completion，任务置为 done（手动「提交成果到OPC」）。
 * complete=false：仅 template-artifacts，不改看板状态（材质完成自动回传）。
 */
export async function publishFinalDeliverable(
  taskId: string,
  opts?: { complete?: boolean; note?: string },
): Promise<{
  queued: boolean;
  reason: string;
  version?: number;
  filename?: string;
  previewFilename?: string;
  path?: string;
  complete?: boolean;
}> {
  if (!opcOutboundReady()) return { queued: false, reason: "opc-disabled" };

  const binding = getBinding(taskId);
  if (!binding) return { queued: false, reason: "no-binding" };

  // 显式 complete=true → 走 completion（除非本侧已知 OPC 已 done）。
  // 显式 complete=false → 只 artifacts。
  // 未传：兼容旧调用，从未完成过则 completion，否则 artifacts。
  const wantComplete =
    opts?.complete === true
      ? true
      : opts?.complete === false
        ? false
        : !binding.opcCompletedAt;
  const complete = wantComplete && !binding.opcCompletedAt;
  const caseRoot = caseDir(img2Root(), binding.caseName, binding.localUserId);
  const exportsDir = path.join(caseRoot, "exports");
  const workGlb = path.join(exportsDir, "model.glb");
  if (!fs.existsSync(workGlb)) {
    return { queued: false, reason: "no-work-glb" };
  }
  try {
    if (fs.statSync(workGlb).size < MIN_DELIVERABLE_GLB_BYTES) {
      return { queued: false, reason: "glb-too-small" };
    }
  } catch {
    return { queued: false, reason: "no-work-glb" };
  }

  const shotSrc = resolveStageScreenshot(caseRoot);
  if (!shotSrc) {
    return { queued: false, reason: "no-stage-screenshot" };
  }

  const filename = deliverableFileName(binding);
  const previewFilename = deliverablePreviewFileName(binding);
  const finalAbs = path.join(exportsDir, filename);
  const previewAbs = path.join(exportsDir, previewFilename);
  fs.mkdirSync(exportsDir, { recursive: true });
  fs.copyFileSync(workGlb, finalAbs);
  fs.copyFileSync(shotSrc, previewAbs);

  const glbBody = fs.readFileSync(finalAbs);
  const previewBody = fs.readFileSync(previewAbs);
  const hash = sha256File(
    Buffer.concat([glbBody, Buffer.from("|"), previewBody]),
  );

  // 业绩图：只要用户点了提交且有阶段截图，就推到 Father（可幂等覆盖）。
  void pushPortfolioPreview(binding, previewAbs).catch((err) => {
    console.warn(
      "[opc-sync] portfolio upload failed",
      err instanceof Error ? err.message : err,
    );
  });
  // 使用记录：同步最新 GLB 到调度中心归档。
  void pushUsageGlb(binding, finalAbs).catch((err) => {
    console.warn(
      "[opc-sync] usage-glb upload failed",
      err instanceof Error ? err.message : err,
    );
  });

  // 仅同步文件时：内容未变可跳过。完成任务时即使文件未变也要再调 completion。
  if (!complete && binding.lastGlbSha256 && binding.lastGlbSha256 === hash) {
    return {
      queued: false,
      reason: "unchanged",
      version: binding.glbVersion,
      filename,
      previewFilename,
      path: finalAbs,
      complete: false,
    };
  }

  const pending = listQueue().find(
    (m) =>
      m.taskId === taskId &&
      m.sha256 === hash &&
      (m.mode || "artifacts") === (complete ? "completion" : "artifacts"),
  );
  if (pending) {
    return {
      queued: false,
      reason: "already-queued",
      version: pending.version,
      filename,
      previewFilename,
      path: finalAbs,
      complete,
    };
  }

  const version = Math.max(
    1,
    (binding.glbVersion || 0) + (binding.lastGlbSha256 === hash ? 0 : 1),
  );
  const files = [
    {
      key: FINAL_GLB_KEY,
      version,
      filename,
      contentType: "model/gltf-binary",
      body: glbBody,
    },
    {
      key: FINAL_PREVIEW_KEY,
      version,
      filename: previewFilename,
      contentType: "image/png",
      body: previewBody,
    },
  ];
  // complete 默认不带说明文案，避免 OPC 产出物出现「完成说明.md」
  const note = opts?.note?.trim() || null;
  const event = complete
    ? await encodeCompletionEvent(files, note)
    : await encodeArtifactEvent(files);
  persistEvent(
    taskId,
    version,
    hash,
    `${filename}+${previewFilename}`,
    event,
    complete ? "completion" : "artifacts",
  );
  patchBinding(taskId, { lastSyncError: null });
  ensureWorker();
  return {
    queued: true,
    reason: complete ? "enqueued-completion" : "enqueued-final",
    version,
    filename,
    previewFilename,
    path: finalAbs,
    complete,
  };
}

async function pushPortfolioPreview(
  binding: OpcBinding,
  previewAbs: string,
): Promise<void> {
  const sched = getSchedulerEnv();
  if (!sched) return;
  if (!fs.existsSync(previewAbs)) return;
  const image = fs.readFileSync(previewAbs);
  await uploadSchedulerPortfolio({
    env: sched,
    taskId: binding.taskId,
    image,
    taskTitle: binding.taskTitle || undefined,
    caseName: binding.caseName,
  });
}

async function pushUsageGlb(
  binding: OpcBinding,
  glbAbs: string,
): Promise<void> {
  const sched = getSchedulerEnv();
  if (!sched) return;
  if (!fs.existsSync(glbAbs)) return;
  const glb = fs.readFileSync(glbAbs);
  await uploadSchedulerUsageGlb({
    env: sched,
    taskId: binding.taskId,
    glb,
    taskTitle: binding.taskTitle || undefined,
    caseName: binding.caseName,
  });
}

/** @deprecated 中间预览勿调用；请用 publishFinalDeliverable */
export async function enqueueGlbIfNeeded(
  taskId: string,
): Promise<{ queued: boolean; reason: string; version?: number }> {
  return publishFinalDeliverable(taskId);
}

/**
 * 材质完成后：只推 template-artifacts（不置 OPC done），并释放调度槽位以便关页。
 * 幂等：仅「第一次真实跑完」回传+关页；早产空壳回传不计入。
 */
export async function tryAutoPublishMaterialArtifacts(taskId: string): Promise<{
  ok: boolean;
  didPublish: boolean;
  /** 已回传且尚未关过页 → 前端应关页一次（含服务端 sweep 先回传的情况） */
  shouldClose: boolean;
  released: boolean;
  reason: string;
  queued?: boolean;
  filename?: string;
  previewFilename?: string;
  complete?: boolean;
}> {
  if (!opcOutboundReady()) {
    return {
      ok: false,
      didPublish: false,
      shouldClose: false,
      released: false,
      reason: "opc-disabled",
    };
  }
  let binding = getBinding(taskId);
  if (!binding) {
    return {
      ok: false,
      didPublish: false,
      shouldClose: false,
      released: false,
      reason: "no-binding",
    };
  }
  if (binding.opcCompletedAt) {
    return {
      ok: true,
      didPublish: false,
      shouldClose: false,
      released: false,
      reason: "already-completed",
    };
  }

  const caseRoot = caseDir(img2Root(), binding.caseName, binding.localUserId);
  const deliverableGlbPath = path.join(
    caseRoot,
    "exports",
    deliverableFileName(binding),
  );

  // 早产回传（材质尚未过 / 空壳 GLB）作废，允许第一次真完成后重新回传并关页。
  if (
    binding.autoArtifactsSyncedAt &&
    isPrematureAutoArtifactSync({
      autoArtifactsSyncedAt: binding.autoArtifactsSyncedAt,
      caseRoot,
      deliverableGlbPath,
    })
  ) {
    patchBinding(taskId, {
      autoArtifactsSyncedAt: null,
      autoClosedAt: null,
      lastGlbSha256: null,
    });
    binding = getBinding(taskId) || binding;
  }

  if (binding.autoArtifactsSyncedAt) {
    // 未 ack 关页：仅「刚回传不久」仍应关一次；久远的旧案视为已关，避免再进误关。
    let shouldClose = false;
    if (!binding.autoClosedAt) {
      const age = Date.now() - Date.parse(binding.autoArtifactsSyncedAt);
      const fresh = Number.isFinite(age) && age >= 0 && age < 10 * 60_000;
      if (fresh) {
        shouldClose = true;
      } else {
        patchBinding(taskId, {
          autoClosedAt: binding.autoArtifactsSyncedAt,
        });
      }
    }
    return {
      ok: true,
      didPublish: false,
      shouldClose,
      released: false,
      reason: "already-auto",
    };
  }

  if (!isMaterialPipelineComplete(caseRoot)) {
    return {
      ok: false,
      didPublish: false,
      shouldClose: false,
      released: false,
      reason: "material-not-complete",
    };
  }

  const result = await publishFinalDeliverable(taskId, { complete: false });
  const accepted =
    result.queued ||
    result.reason === "unchanged" ||
    result.reason === "already-queued";
  if (!accepted) {
    return {
      ok: false,
      didPublish: false,
      shouldClose: false,
      released: false,
      reason: result.reason,
      queued: result.queued,
      filename: result.filename,
      previewFilename: result.previewFilename,
      complete: false,
    };
  }

  if (result.queued) {
    await processQueueOnce();
  }
  patchBinding(taskId, {
    autoArtifactsSyncedAt: new Date().toISOString(),
  });

  // 释放建模服务槽位（调度 done ≠ OPC 看板 done）
  let released = false;
  try {
    released = await leaveSchedulerTask(taskId, "done");
  } catch {
    released = false;
  }

  const after = getBinding(taskId);
  return {
    ok: true,
    didPublish: true,
    shouldClose: !after?.autoClosedAt,
    released,
    reason: result.reason,
    queued: result.queued,
    filename: result.filename,
    previewFilename: result.previewFilename,
    complete: false,
  };
}

/** 前端关页前确认：之后再进工作区不再自动关。 */
export function ackAutoMaterialClosed(taskId: string): boolean {
  const binding = getBinding(taskId);
  if (!binding) return false;
  if (binding.autoClosedAt) return true;
  if (!binding.autoArtifactsSyncedAt) return false;
  patchBinding(taskId, { autoClosedAt: new Date().toISOString() });
  return true;
}

export function listQueue(): QueueMeta[] {
  const dir = queueDir();
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readMeta(path.join(dir, f)))
    .filter((m): m is QueueMeta => Boolean(m));
}

function backoffMs(attempts: number): number {
  const base = Math.min(5 * 60_000, 5_000 * 2 ** Math.max(0, attempts - 1));
  return base;
}

export async function processQueueOnce(): Promise<number> {
  if (!opcOutboundReady()) return 0;

  const now = Date.now();
  let sent = 0;
  for (const meta of listQueue()) {
    const terminalStuck =
      (meta.mode || "artifacts") === "completion" &&
      /already terminal/i.test(String(meta.lastError || ""));
    // 终态 completion 不必再等退避，立刻丢掉并改推 artifacts。
    if (!terminalStuck && Date.parse(meta.nextAttemptAt) > now) continue;
    const bin = bodyPath(meta.key);
    if (!fs.existsSync(bin)) {
      try {
        fs.unlinkSync(metaPath(meta.key));
      } catch {
        /* ignore */
      }
      continue;
    }
    const body = fs.readFileSync(bin);
    try {
      const mode = (meta.mode || "artifacts") as "artifacts" | "completion";
      await deliverEncodedEvent({
        taskId: meta.taskId,
        mode,
        event: { key: meta.key, contentType: meta.contentType, body },
      });
      const deliveredAt = new Date().toISOString();
      patchBinding(meta.taskId, {
        lastGlbSha256: meta.sha256,
        glbVersion: meta.version,
        lastSyncAt: deliveredAt,
        lastSyncError: null,
        ...(mode === "completion" ? { opcCompletedAt: deliveredAt } : {}),
      });
      try {
        fs.unlinkSync(bin);
      } catch {
        /* ignore */
      }
      try {
        fs.unlinkSync(metaPath(meta.key));
      } catch {
        /* ignore */
      }
      sent += 1;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // 已完成任务上的 completion 永远推不过：丢掉并改推 artifacts 覆盖。
      if (
        (meta.mode || "artifacts") === "completion" &&
        /already terminal/i.test(message)
      ) {
        try {
          fs.unlinkSync(bin);
        } catch {
          /* ignore */
        }
        try {
          fs.unlinkSync(metaPath(meta.key));
        } catch {
          /* ignore */
        }
        patchBinding(meta.taskId, { lastSyncError: null });
        try {
          await publishFinalDeliverable(meta.taskId, { complete: false });
        } catch (repubErr) {
          const repubMsg =
            repubErr instanceof Error ? repubErr.message : String(repubErr);
          patchBinding(meta.taskId, { lastSyncError: repubMsg });
        }
        continue;
      }
      const attempts = meta.attempts + 1;
      writeMeta({
        ...meta,
        attempts,
        nextAttemptAt: new Date(Date.now() + backoffMs(attempts)).toISOString(),
        lastError: message,
      });
      patchBinding(meta.taskId, { lastSyncError: message });
    }
  }
  return sent;
}

declare global {
  // eslint-disable-next-line no-var
  var __opcSyncWorker: { timer?: ReturnType<typeof setInterval> } | undefined;
}

/** 服务端兜底：材质已过但前端没触发时，自动 template-artifacts。 */
async function sweepAutoMaterialArtifacts(): Promise<void> {
  for (const b of listBindings()) {
    if (b.opcCompletedAt) continue;
    const caseRoot = caseDir(img2Root(), b.caseName, b.localUserId);
    const deliverableGlbPath = path.join(
      caseRoot,
      "exports",
      deliverableFileName(b),
    );
    const premature =
      Boolean(b.autoArtifactsSyncedAt) &&
      isPrematureAutoArtifactSync({
        autoArtifactsSyncedAt: b.autoArtifactsSyncedAt,
        caseRoot,
        deliverableGlbPath,
      });
    // 已真实回传过的跳过；早产标记仍要进入 tryAuto 以便作废并重推终稿。
    if (b.autoArtifactsSyncedAt && !premature) continue;
    if (!isMaterialPipelineComplete(caseRoot)) continue;
    try {
      const r = await tryAutoPublishMaterialArtifacts(b.taskId);
      if (r.didPublish) {
        console.info(
          "[opc-sync] auto-material",
          b.taskId,
          r.reason,
          r.filename || "",
        );
      }
    } catch (err) {
      console.warn(
        "[opc-sync] auto-material",
        b.taskId,
        err instanceof Error ? err.message : err,
      );
    }
  }
}

/** 只处理已入队的最终产物，不扫描中间 model.glb。 */
export function ensureWorker(): void {
  ensureSchedulerWorker();
  if (globalThis.__opcSyncWorker?.timer) return;
  if (!opcOutboundReady()) return;
  globalThis.__opcSyncWorker = {};
  const tick = async () => {
    try {
      await processQueueOnce();
      await sweepAutoMaterialArtifacts();
    } catch (err) {
      console.warn(
        "[opc-sync]",
        err instanceof Error ? err.message : String(err),
      );
    }
  };
  globalThis.__opcSyncWorker.timer = setInterval(() => {
    void tick();
  }, 5_000);
  void tick();
}

/** 兼容旧 API：不再自动扫描中间 GLB。 */
export async function scanAndEnqueueAll(): Promise<number> {
  return 0;
}

import { requireApiUser } from "@/lib/requireApiUser";
import {
  getBinding,
  getBindingByCase,
  isOpcLocalUserId,
  listBindings,
} from "@/lib/opc/bindings";
import { readOpcSessionFromCookieHeader } from "@/lib/opc/session";
import {
  publishFinalDeliverable,
  tryAutoPublishMaterialArtifacts,
  ackAutoMaterialClosed,
  ensureWorker,
  listQueue,
  processQueueOnce,
} from "@/lib/opc/artifactSync";
import { getOpcConfig } from "@/lib/opc/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    await requireApiUser(req);
  } catch {
    return Response.json({ error: "未登录" }, { status: 401 });
  }
  ensureWorker();
  return Response.json({
    opcConfigured: getOpcConfig().enabled,
    bindings: listBindings(),
    queue: listQueue().map((q) => ({
      taskId: q.taskId,
      key: q.key,
      version: q.version,
      filename: q.filename,
      attempts: q.attempts,
      nextAttemptAt: q.nextAttemptAt,
      lastError: q.lastError,
    })),
  });
}

export async function POST(req: Request) {
  let userId: string;
  try {
    userId = await requireApiUser(req);
  } catch {
    return Response.json({ error: "未登录" }, { status: 401 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    action?: string;
    taskId?: string;
    case?: string;
    /** 仅 publish-final：true=置 OPC done；false=只回传文件 */
    complete?: boolean;
  };
  const action = body.action || "process";
  ensureWorker();

  if (action === "process") {
    const sent = await processQueueOnce();
    return Response.json({ ok: true, sent });
  }

  const session = readOpcSessionFromCookieHeader(req.headers.get("cookie"));
  let taskId = String(body.taskId || "").trim();
  if (!taskId && body.case) {
    const b = getBindingByCase(String(body.case));
    taskId = b?.taskId || "";
  }
  if (!taskId && session) taskId = session.taskId;

  if (!taskId) {
    return Response.json({ error: "缺少 taskId" }, { status: 400 });
  }

  const binding = getBinding(taskId);
  if (!binding) {
    return Response.json({ error: "未找到 OPC 任务绑定" }, { status: 404 });
  }
  if (isOpcLocalUserId(userId)) {
    if (binding.localUserId !== userId) {
      return Response.json({ error: "无权同步该任务" }, { status: 403 });
    }
    if (session && session.taskId !== taskId) {
      return Response.json({ error: "无权同步该任务" }, { status: 403 });
    }
  }

  // 材质完成自动回传：template-artifacts，不置 done，并释放调度槽位
  if (action === "auto-material") {
    const result = await tryAutoPublishMaterialArtifacts(taskId);
    return Response.json({
      ...result,
      binding: getBinding(taskId),
    });
  }

  // 前端已执行首次关页：标记后不再自动关
  if (action === "auto-close-ack") {
    const ok = ackAutoMaterialClosed(taskId);
    return Response.json({
      ok,
      binding: getBinding(taskId),
    });
  }

  // 手动提交：默认 complete=true → template-completion 置 done
  if (action === "publish-final" || action === "enqueue") {
    const complete = body.complete !== false;
    const result = await publishFinalDeliverable(taskId, { complete });
    if (result.queued) {
      await processQueueOnce();
    }
    return Response.json({ ok: true, ...result, binding: getBinding(taskId) });
  }

  return Response.json({ error: `未知 action: ${action}` }, { status: 400 });
}

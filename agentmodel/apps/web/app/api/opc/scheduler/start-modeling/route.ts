import { requireApiUser } from "@/lib/requireApiUser";
import { getBinding, isOpcLocalUserId } from "@/lib/opc/bindings";
import { readOpcSessionFromCookieHeader } from "@/lib/opc/session";
import { getSchedulerEnv, schedulerFetch } from "@/lib/opc/schedulerClient";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * After user configured the case: enqueue on Father for a real modeling seat.
 * Returns assigned redirectUrl or waitingUrl.
 */
export async function POST(req: Request) {
  let userId: string;
  try {
    userId = await requireApiUser(req);
  } catch {
    return Response.json({ error: "未登录" }, { status: 401 });
  }

  const env = getSchedulerEnv();
  if (!env) {
    return Response.json({ error: "未配置 SCHEDULER_ORIGIN" }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as { taskId?: string };
  const session = readOpcSessionFromCookieHeader(req.headers.get("cookie"));
  let taskId = String(body.taskId || session?.taskId || "").trim();
  if (!taskId) {
    return Response.json({ error: "缺少 taskId" }, { status: 400 });
  }

  const binding = getBinding(taskId);
  if (!binding) {
    return Response.json({ error: "未找到 OPC 绑定" }, { status: 404 });
  }
  if (isOpcLocalUserId(userId) && binding.localUserId !== userId) {
    return Response.json({ error: "无权操作该任务" }, { status: 403 });
  }

  try {
    const res = await schedulerFetch(env, "/api/entry/start-modeling", {
      json: { taskId },
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      return Response.json(
        { error: data.error || `调度失败 HTTP ${res.status}` },
        { status: res.status },
      );
    }
    return Response.json({ ok: true, ...data, binding });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 502 },
    );
  }
}

import { readOpcSessionFromCookieHeader } from "@/lib/opc/session";
import {
  getSchedulerEnv,
  leaveSchedulerTask,
} from "@/lib/opc/schedulerClient";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Browser closed the modeling page → free scheduler slot.
 * Same task must re-queue on next OPC open.
 */
export async function POST(req: Request) {
  if (!getSchedulerEnv()) {
    return Response.json({ ok: true, skipped: true, reason: "no-scheduler" });
  }

  let taskId = "";
  try {
    const body = (await req.json()) as { taskId?: string };
    taskId = String(body.taskId || "").trim();
  } catch {
    /* sendBeacon / empty */
  }

  const session = readOpcSessionFromCookieHeader(req.headers.get("cookie"));
  if (session?.taskId) {
    if (!taskId) taskId = session.taskId;
    else if (taskId !== session.taskId) {
      return Response.json({ error: "taskId 与会话不一致" }, { status: 403 });
    }
  }

  if (!taskId) {
    return Response.json({ error: "缺少 taskId" }, { status: 400 });
  }

  const released = await leaveSchedulerTask(
    taskId,
    "cancelled",
    "browser-leave",
  );
  return Response.json({ ok: true, released, taskId });
}

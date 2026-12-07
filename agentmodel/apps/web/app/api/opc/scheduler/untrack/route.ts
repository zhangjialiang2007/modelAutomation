import { readOpcSessionFromCookieHeader } from "@/lib/opc/session";
import {
  getSchedulerEnv,
  untrackSchedulerTaskLocal,
} from "@/lib/opc/schedulerClient";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Clear local seat tracking WITHOUT telling Father (yield to waiting page).
 * Avoids release→re-assign thrash when start-modeling returns queued.
 */
export async function POST(req: Request) {
  if (!getSchedulerEnv()) {
    return Response.json({ ok: true, skipped: true });
  }

  const session = readOpcSessionFromCookieHeader(req.headers.get("cookie"));
  let taskId = session?.taskId || "";
  try {
    const body = (await req.json()) as { taskId?: string };
    const fromBody = String(body.taskId || "").trim();
    if (fromBody) taskId = fromBody;
  } catch {
    /* empty */
  }

  if (!taskId) {
    return Response.json({ error: "缺少 taskId" }, { status: 400 });
  }
  if (session?.taskId && session.taskId !== taskId) {
    return Response.json({ error: "taskId 与会话不一致" }, { status: 403 });
  }

  const cleared = untrackSchedulerTaskLocal(taskId);
  return Response.json({ ok: true, cleared, taskId });
}

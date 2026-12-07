import { requireApiUser } from "@/lib/requireApiUser";
import { isOpcWorkspaceUser } from "@/lib/auth";
import { getBindingByCase } from "@/lib/opc/bindings";
import {
  acquireSlot,
  cancelQueue,
  confirmWait,
  getQueueStatus,
  heartbeat,
  releaseSlot,
  requestSlot,
} from "@/lib/modelingQueue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function assertCaseAccess(userId: string, caseName: string) {
  const name = String(caseName || "").trim();
  if (!name) throw new Error("缺少 case");
  if (isOpcWorkspaceUser(userId)) {
    const binding = getBindingByCase(name);
    if (!binding || binding.localUserId !== userId) {
      throw new Error("无权操作该 OPC 任务队列");
    }
  }
  return name;
}

export async function GET(req: Request) {
  try {
    const userId = await requireApiUser(req);
    const url = new URL(req.url);
    const caseName = assertCaseAccess(
      userId,
      url.searchParams.get("case") || "",
    );
    const view = getQueueStatus(caseName, userId);
    return Response.json({ ok: true, ...view, userId });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = /未登录|无权/.test(message) ? 403 : 400;
    return Response.json({ error: message }, { status });
  }
}

export async function POST(req: Request) {
  try {
    const userId = await requireApiUser(req);
    const body = (await req.json().catch(() => ({}))) as {
      action?: string;
      case?: string;
      caseName?: string;
    };
    const caseName = assertCaseAccess(
      userId,
      body.caseName || body.case || "",
    );
    const action = String(body.action || "status").trim();

    if (action === "status") {
      return Response.json({
        ok: true,
        ...getQueueStatus(caseName, userId),
        userId,
      });
    }
    if (action === "request") {
      const view = requestSlot(caseName, userId);
      return Response.json({ ok: true, ...view, userId });
    }
    if (action === "confirm") {
      const view = confirmWait(caseName, userId);
      return Response.json({
        ok: true,
        ...view,
        granted: view.state === "granted",
        userId,
      });
    }
    if (action === "cancel") {
      const view = cancelQueue(caseName, userId);
      return Response.json({ ok: true, ...view, userId });
    }
    if (action === "heartbeat") {
      const view = heartbeat(caseName, userId);
      return Response.json({ ok: true, ...view, userId });
    }
    if (action === "acquire") {
      const view = acquireSlot(caseName, userId);
      return Response.json({ ok: true, ...view, userId });
    }
    if (action === "release") {
      const view = releaseSlot(caseName, userId);
      return Response.json({ ok: true, ...view, userId });
    }

    return Response.json({ error: `未知 action: ${action}` }, { status: 400 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = /未登录|无权/.test(message) ? 403 : 400;
    return Response.json({ error: message }, { status });
  }
}

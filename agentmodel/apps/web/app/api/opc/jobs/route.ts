import { requireApiUser } from "@/lib/requireApiUser";
import { getBindingByCase, isOpcLocalUserId } from "@/lib/opc/bindings";
import { readOpcSessionFromCookieHeader } from "@/lib/opc/session";
import {
  cancelOpcJob,
  ensureOpcJobsResumed,
  getJobForCase,
} from "@/lib/opc/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 遗留查询/取消接口。OPC 建模已改回前台对话（关页即停），不再接受 start。
 */
function assertOpcCaseAccess(req: Request, caseName: string, userId: string) {
  if (!isOpcLocalUserId(userId)) {
    throw new Error("仅 OPC 会话可使用后台连跑");
  }
  const binding = getBindingByCase(caseName);
  if (!binding) {
    throw new Error("未找到该案的 OPC 绑定，请从 OPC 重新打开");
  }
  if (binding.localUserId !== userId) {
    throw new Error("无权操作该任务的后台建模");
  }
  const session = readOpcSessionFromCookieHeader(req.headers.get("cookie"));
  if (session && binding.taskId !== session.taskId) {
    throw new Error("无权操作该任务的后台建模");
  }
  return binding;
}

export async function GET(req: Request) {
  try {
    const userId = await requireApiUser(req);
    ensureOpcJobsResumed();
    const url = new URL(req.url);
    const caseName = (url.searchParams.get("case") || "").trim();
    if (!caseName) {
      return Response.json({ error: "缺少 case" }, { status: 400 });
    }
    const binding = assertOpcCaseAccess(req, caseName, userId);
    const job = getJobForCase(caseName);
    const busy = Boolean(
      job && (job.status === "queued" || job.status === "running"),
    );
    return Response.json({
      ok: true,
      job: job
        ? {
            id: job.id,
            caseName: job.caseName,
            taskId: job.taskId,
            status: job.status,
            statusLine: job.statusLine,
            error: job.error || null,
            sessionId: job.sessionId,
            createdAt: job.createdAt,
            updatedAt: job.updatedAt,
            startedAt: job.startedAt,
            finishedAt: job.finishedAt,
          }
        : null,
      busy,
      binding: {
        taskId: binding.taskId,
        caseName: binding.caseName,
        taskTitle: binding.taskTitle || null,
        glbVersion: binding.glbVersion || 0,
        lastSyncAt: binding.lastSyncAt || null,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = /未登录|缺少 OPC|无权|仅 OPC|未找到/.test(message)
      ? 403
      : 400;
    return Response.json({ error: message }, { status });
  }
}

export async function POST(req: Request) {
  try {
    const userId = await requireApiUser(req);
    ensureOpcJobsResumed();
    const body = (await req.json()) as {
      action?: string;
      case?: string;
      caseName?: string;
      message?: string;
      images?: string[];
      sessionId?: string;
      autoPipeline?: boolean;
      llm?: {
        apiKey?: string;
        baseURL?: string;
        model?: string;
      };
      taskId?: string;
    };
    const caseName = String(body.caseName || body.case || "").trim();
    if (!caseName) {
      return Response.json({ error: "缺少 case" }, { status: 400 });
    }
    const binding = assertOpcCaseAccess(req, caseName, userId);
    const action = body.action || "start";

    if (action === "cancel") {
      const job = cancelOpcJob(caseName);
      return Response.json({ ok: true, job });
    }

    if (action === "start") {
      return Response.json(
        {
          error:
            "OPC 已改回前台对话建模（关页即停），不再支持后台连跑。请在工作区直接点「开始 AI 建模」。",
        },
        { status: 410 },
      );
    }

    return Response.json({ error: `未知 action: ${action}` }, { status: 400 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = /未登录|缺少 OPC|无权|仅 OPC|未找到/.test(message)
      ? 403
      : 400;
    return Response.json({ error: message }, { status });
  }
}

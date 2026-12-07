import fs from "node:fs";
import path from "node:path";
import { caseDir } from "@agent/runtime";
import { authCookieHeader, mintAuthToken, OPC_DISPLAY_NAME } from "@/lib/auth";
import { resolveAgentRoot } from "@/lib/agentRoot";
import { requireOpcConfig, getOpcConfig } from "@/lib/opc/config";
import { exchangeTaskAccess } from "@/lib/opc/protocol";
import {
  caseNameForTaskId,
  getBinding,
  isOpcLocalUserId,
  upsertBinding,
} from "@/lib/opc/bindings";
import {
  clearOpcSessionCookieHeader,
  mintOpcSessionCookie,
  readOpcSessionFromCookieHeader,
} from "@/lib/opc/session";
import { ensureWorker } from "@/lib/opc/artifactSync";
import { ensureOpcJobsResumed } from "@/lib/opc/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function img2Root(): string {
  return (
    process.env.IMG2THINGJS_ROOT?.trim() ||
    path.join(resolveAgentRoot(), "projects", "img2thingjs")
  );
}

function caseExists(caseName: string, localUserId: string): boolean {
  try {
    if (!isOpcLocalUserId(localUserId)) return false;
    const dir = caseDir(img2Root(), caseName, localUserId);
    return fs.existsSync(dir);
  } catch {
    return false;
  }
}

function appendSetCookies(headers: Headers, cookies: string[]) {
  for (const c of cookies) headers.append("Set-Cookie", c);
}

/** Current OPC session + binding (requires opc cookies). */
export async function GET(req: Request) {
  const cfg = getOpcConfig();
  const session = readOpcSessionFromCookieHeader(req.headers.get("cookie"));
  if (!session) {
    return Response.json({
      authenticated: false,
      opcConfigured: cfg.enabled,
      binding: null,
    });
  }
  const binding = getBinding(session.taskId);
  if (binding) {
    ensureWorker();
    ensureOpcJobsResumed();
  }
  return Response.json({
    authenticated: true,
    opcConfigured: cfg.enabled,
    user: {
      id: binding?.localUserId || "opc",
      displayName: OPC_DISPLAY_NAME,
    },
    session: {
      taskId: session.taskId,
      companyId: session.companyId,
      opcUserId: session.opcUserId,
      exp: session.exp,
    },
    binding: binding
      ? {
          ...binding,
          caseExists: caseExists(binding.caseName, binding.localUserId),
        }
      : null,
  });
}

/** Browser hands ticket; backend exchanges with OPC and establishes local session. */
export async function POST(req: Request) {
  try {
    const cfg = requireOpcConfig();
    const body = (await req.json()) as {
      taskId?: string;
      ticket?: string;
      audience?: string;
      taskTitle?: string;
      action?: string;
    };

    if (body.action === "logout") {
      const headers = new Headers({ "Content-Type": "application/json" });
      appendSetCookies(headers, [clearOpcSessionCookieHeader()]);
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
    }

    const taskId = String(body.taskId || "").trim();
    const ticket = String(body.ticket || "").trim();
    const audience = String(body.audience || "").trim();
    if (!taskId || !ticket || !audience) {
      return Response.json(
        { error: "缺少 taskId / ticket / audience" },
        { status: 400 },
      );
    }
    if (audience !== cfg.serviceOrigin) {
      return Response.json({ error: "Audience 不匹配" }, { status: 400 });
    }

    const who = await exchangeTaskAccess(
      { taskId, ticket, audience },
      cfg,
    );

    const binding = upsertBinding({
      taskId: who.taskId,
      companyId: who.companyId,
      opcUserId: who.userId,
      companyName: who.companyName,
      audience: who.audience,
      caseName: caseNameForTaskId(who.taskId),
      taskTitle: body.taskTitle ? String(body.taskTitle) : undefined,
    });

    // 旧案曾落在共用 workspace/opc/，登录时迁到该用户独立目录
    try {
      if (binding.localUserId !== "opc") {
        const root = img2Root();
        const from = caseDir(root, binding.caseName, "opc");
        const to = caseDir(root, binding.caseName, binding.localUserId);
        if (fs.existsSync(from) && !fs.existsSync(to)) {
          fs.mkdirSync(path.dirname(to), { recursive: true });
          fs.renameSync(from, to);
        }
      }
    } catch {
      /* ignore migrate errors; caseExists 仍可判定 */
    }

    const authToken = await mintAuthToken(binding.localUserId);
    const opc = mintOpcSessionCookie(binding);
    const exists = caseExists(binding.caseName, binding.localUserId);
    ensureWorker();

    const headers = new Headers({ "Content-Type": "application/json" });
    appendSetCookies(headers, [authCookieHeader(authToken), opc.header]);

    return new Response(
      JSON.stringify({
        ok: true,
        redirectTo: exists
          ? `/work?case=${encodeURIComponent(binding.caseName)}`
          : `/?opcTask=${encodeURIComponent(binding.taskId)}`,
        binding: { ...binding, caseExists: exists },
        user: { id: binding.localUserId, displayName: OPC_DISPLAY_NAME },
      }),
      { status: 200, headers },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: message }, { status: 400 });
  }
}

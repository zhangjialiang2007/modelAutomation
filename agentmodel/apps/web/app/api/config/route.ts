import { getDefaultLlmForUser } from "@/lib/runtime";
import { requireApiUser } from "@/lib/requireApiUser";
import { isOpcWorkspaceUser } from "@/lib/auth";
import { isClientMode } from "@/lib/agentRoot";
import {
  getClientConfigPath,
  writeClientConfig,
} from "@/lib/clientConfig";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  let userId: string | null = null;
  try {
    userId = await requireApiUser(req);
  } catch {
    userId = null;
  }
  const llm = getDefaultLlmForUser(userId);
  const opcManaged = Boolean(userId && isOpcWorkspaceUser(userId));
  return Response.json({
    userId,
    clientMode: isClientMode(),
    configPath: getClientConfigPath(),
    opcManagedLlm: opcManaged,
    llm: {
      // OPC 不把统一 Key 下发到浏览器；服务端 chat 会强制注入
      apiKey: opcManaged ? "" : llm.apiKey,
      baseURL: llm.baseURL,
      model: llm.model,
    },
  });
}

/** Persist LLM defaults to client config file (Electron). */
export async function PUT(req: Request) {
  if (!isClientMode() || !getClientConfigPath()) {
    return Response.json(
      { error: "仅客户端模式可写入本地配置文件" },
      { status: 400 },
    );
  }
  try {
    await requireApiUser(req);
  } catch {
    return Response.json({ error: "未登录" }, { status: 401 });
  }

  let body: { llm?: { apiKey?: string; baseURL?: string; model?: string } };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: "无效 JSON" }, { status: 400 });
  }

  const saved = writeClientConfig({ llm: body.llm });
  // Invalidate runtime singleton so next chat picks up new defaults
  globalThis.__agentRuntime = undefined;
  globalThis.__agentRuntimeVersion = undefined;

  return Response.json({
    ok: true,
    llm: saved.llm,
    configPath: getClientConfigPath(),
  });
}

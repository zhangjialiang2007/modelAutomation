import { getDefaultLlmForUser, getRuntime } from "@/lib/runtime";
import { requireApiUser } from "@/lib/requireApiUser";
import { isOpcWorkspaceUser } from "@/lib/auth";
import type { AgentEvent, ChatImageInput, LlmConfig } from "@agent/runtime";
import { noteCaseLlmUsage } from "@/lib/opc/taskTokens";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function encodeSse(event: AgentEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

function pickLlm(raw: unknown): Partial<LlmConfig> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const out: Partial<LlmConfig> = {};
  if (typeof o.apiKey === "string" && o.apiKey.trim()) out.apiKey = o.apiKey.trim();
  if (typeof o.baseURL === "string" && o.baseURL.trim()) {
    out.baseURL = o.baseURL.trim();
  }
  if (typeof o.model === "string" && o.model.trim()) out.model = o.model.trim();
  return Object.keys(out).length > 0 ? out : undefined;
}

function pickImages(raw: unknown): ChatImageInput[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ChatImageInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const url = (item as { url?: unknown }).url;
    if (typeof url !== "string") continue;
    if (!url.startsWith("data:image/")) continue;
    // Accept large pastes; runtime shrinks before LLM call
    if (url.length > 25_000_000) continue;
    out.push({ url });
    if (out.length >= 3) break;
  }
  return out.length ? out : undefined;
}

export async function POST(req: Request) {
  try {
    const userId = await requireApiUser(req);
    const body = (await req.json()) as {
      message?: string;
      sessionId?: string;
      llm?: unknown;
      images?: unknown;
      caseName?: string;
      autoPipeline?: unknown;
    };

    const message = (body.message ?? "").trim();
    const images = pickImages(body.images);
    const caseName =
      typeof body.caseName === "string" ? body.caseName.trim() : "";
    const autoPipeline =
      typeof body.autoPipeline === "boolean" ? body.autoPipeline : true;
    if (!message && !images?.length) {
      return Response.json(
        { error: "请输入文字或添加图片" },
        { status: 400 },
      );
    }

    const agent = getRuntime();
    // OPC：统一服务端模型配置，忽略侧栏/本地覆盖
    const llm = isOpcWorkspaceUser(userId)
      ? getDefaultLlmForUser(userId)
      : pickLlm(body.llm);
    const encoder = new TextEncoder();
    const abort = new AbortController();

    req.signal.addEventListener("abort", () => abort.abort());

    const stream = new ReadableStream({
      async start(controller) {
        // SSE 注释心跳: 防 Next dev / 浏览器代理把长连接掐掉
        const heartbeat = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(`: keepalive ${Date.now()}\n\n`));
          } catch {
            /* 流已关闭 */
          }
        }, 15_000);
        try {
          for await (const event of agent.chat({
            message: message || "请查看我发送的图片。",
            sessionId: body.sessionId,
            signal: abort.signal,
            llm,
            images,
            caseName: caseName || undefined,
            userId,
            autoPipeline,
          })) {
            if (event.type === "usage") {
              noteCaseLlmUsage(caseName, event.usage);
            }
            controller.enqueue(encoder.encode(encodeSse(event)));
          }
        } catch (err) {
          const message =
            err instanceof Error ? err.message : "未知错误";
          // 用 type:error 标识"流中断错误", 前端能识别做重试
          controller.enqueue(
            encoder.encode(
              encodeSse({ type: "error", message: `[stream] ${message}` }),
            ),
          );
        } finally {
          clearInterval(heartbeat);
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "服务启动失败";
    const status = message === "未登录" ? 401 : 500;
    return Response.json({ error: message }, { status });
  }
}

import { getRuntime } from "@/lib/runtime";
import { requireApiUser } from "@/lib/requireApiUser";
import { contentText, type ChatMessage, type ContentPart } from "@agent/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type TimelineDto =
  | { kind: "text"; role: "user" | "assistant"; text: string; images?: string[] }
  | { kind: "tool"; name: string; arguments: string; result?: string }
  | { kind: "status"; message: string };

/** 勿用 \\b：JS 词边界不认中文；另覆盖 `[系统催办` 内嵌整段强制推进。 */
function isInternalAgentPrompt(text: string): boolean {
  const t = String(text || "").trimStart();
  return (
    /^\[IMG2_CONTINUE\]/i.test(t) ||
    /^\[强制推进[\s\]]/i.test(t) ||
    /^\[系统催办[\s\]]/i.test(t) ||
    /^\[死循环排障/i.test(t) ||
    /^\[IMG2_AUTO_PIPELINE/i.test(t) ||
    /^\[IMG2_LOCAL_PATCH\]/i.test(t) ||
    /^请继续 Blender case：/i.test(t) ||
    /^请继续 img2thingjs case：/i.test(t) ||
    /主流程未完成，禁止结束/.test(t) ||
    /\[强制推进[\s\]]/.test(t)
  );
}

function compactInternalPrompt(text: string): string {
  const head = String(text || "");
  const force = head.match(/强制推进\s+(\w+)(?:\s+(\d+\/\d+))?/);
  if (force) {
    if (force[1] && force[2]) return `系统催写 · ${force[1]}（${force[2]}）`;
    if (force[1]) return `系统催写 · ${force[1]}`;
  }
  const urge = head.match(/系统催办\s+(\d+\/\d+)/);
  if (urge?.[1]) return `系统催办（${urge[1]}）`;
  if (/死循环排障/.test(head)) return "系统排障 · 已注入修复计划";
  return "已发起建模续做";
}

function imagesFromContent(content: ChatMessage["content"]): string[] | undefined {
  if (typeof content === "string" || !Array.isArray(content)) return undefined;
  const urls = content
    .filter(
      (p): p is ContentPart & { type: "image_url" } => p.type === "image_url",
    )
    .map((p) => p.image_url.url)
    .filter((u) => typeof u === "string" && u.length > 0);
  return urls.length ? urls : undefined;
}

function messagesToTimeline(messages: ChatMessage[]): TimelineDto[] {
  const items: TimelineDto[] = [];

  for (const m of messages) {
    if (m.role === "system") continue;

    if (m.role === "user") {
      const text = contentText(m.content).trim();
      const images = imagesFromContent(m.content);
      // 内部催写只留一行状态，不带证据图，避免 OPC 对话刷屏
      if (text && isInternalAgentPrompt(text)) {
        const message = compactInternalPrompt(text);
        const last = items[items.length - 1];
        if (last?.kind === "status" && last.message === message) continue;
        items.push({ kind: "status", message });
        continue;
      }
      if (text || images?.length) {
        items.push({
          kind: "text",
          role: "user",
          text: text || "（图片）",
          images,
        });
      }
      continue;
    }

    if (m.role === "assistant") {
      if (m.tool_calls?.length) {
        for (const call of m.tool_calls) {
          items.push({
            kind: "tool",
            name: call.function.name,
            arguments: call.function.arguments || "{}",
          });
        }
      }
      const text = contentText(m.content).trim();
      if (text) {
        items.push({ kind: "text", role: "assistant", text });
      }
      continue;
    }

    if (m.role === "tool") {
      const result = contentText(m.content);
      for (let i = items.length - 1; i >= 0; i--) {
        const it = items[i];
        if (
          it.kind === "tool" &&
          it.result === undefined &&
          (!m.name || it.name === m.name)
        ) {
          items[i] = { ...it, result };
          break;
        }
      }
    }
  }

  return items;
}

/** GET ?case=xxx | ?sessionId=xxx — 取绑定会话与可渲染历史 */
export async function GET(req: Request) {
  try {
    const userId = await requireApiUser(req);
    const url = new URL(req.url);
    const caseName = (url.searchParams.get("case") || "").trim();
    const sessionId = (url.searchParams.get("sessionId") || "").trim();
    const create = url.searchParams.get("create") === "1";
    const sessionCaseKey =
      caseName ? `${userId}/${caseName}` : "";

    const agent = getRuntime();
    let session = sessionId
      ? agent.sessions.get(sessionId)
      : sessionCaseKey
        ? agent.sessions.findByCase(sessionCaseKey)
        : undefined;

    if (!session && sessionCaseKey && create) {
      session = agent.sessions.ensureForCase(sessionCaseKey);
    }

    if (!session) {
      return Response.json({
        found: false,
        sessionId: null,
        caseName: caseName || null,
        userId,
        items: [],
      });
    }

    return Response.json({
      found: true,
      sessionId: session.id,
      caseName: caseName || session.caseName || null,
      userId,
      updatedAt: session.updatedAt,
      items: messagesToTimeline(session.messages),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json(
      { error: message },
      { status: message === "未登录" ? 401 : 500 },
    );
  }
}

/** POST { action: 'ensure', case } — 确保 case 有会话并返回历史 */
export async function POST(req: Request) {
  try {
    const userId = await requireApiUser(req);
    const body = (await req.json()) as {
      action?: string;
      case?: string;
      sessionId?: string;
    };
    const action = body.action || "ensure";
    const caseName = (body.case || "").trim();
    const sessionCaseKey = caseName ? `${userId}/${caseName}` : "";
    const agent = getRuntime();

    if (action === "ensure") {
      if (!caseName) {
        return Response.json({ error: "缺少 case" }, { status: 400 });
      }
      const session = agent.sessions.ensureForCase(sessionCaseKey);
      return Response.json({
        found: true,
        sessionId: session.id,
        caseName,
        userId,
        updatedAt: session.updatedAt,
        items: messagesToTimeline(session.messages),
      });
    }

    if (action === "bind") {
      const sid = (body.sessionId || "").trim();
      if (!sid || !caseName) {
        return Response.json(
          { error: "需要 sessionId 与 case" },
          { status: 400 },
        );
      }
      const session = agent.sessions.bindCase(sid, sessionCaseKey);
      if (!session) {
        return Response.json({ error: "会话不存在" }, { status: 404 });
      }
      return Response.json({
        found: true,
        sessionId: session.id,
        caseName,
        userId,
        items: messagesToTimeline(session.messages),
      });
    }

    if (action === "reset") {
      if (!caseName) {
        return Response.json({ error: "缺少 case" }, { status: 400 });
      }
      const session = agent.sessions.resetForCase(sessionCaseKey);
      return Response.json({
        found: true,
        sessionId: session.id,
        caseName,
        userId,
        updatedAt: session.updatedAt,
        items: [],
      });
    }

    return Response.json({ error: `未知 action: ${action}` }, { status: 400 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json(
      { error: message },
      { status: message === "未登录" ? 401 : 500 },
    );
  }
}

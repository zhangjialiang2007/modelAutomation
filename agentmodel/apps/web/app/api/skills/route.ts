import { getRuntime } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const agent = getRuntime();
    return Response.json({ skills: agent.skills.list() });
  } catch (err) {
    const message = err instanceof Error ? err.message : "服务启动失败";
    return Response.json({ error: message }, { status: 500 });
  }
}

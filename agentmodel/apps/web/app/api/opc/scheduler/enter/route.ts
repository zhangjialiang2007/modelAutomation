import { authCookieHeader } from "@/lib/auth";
import { takeSchedulerHandoff } from "@/lib/opc/schedulerHandoff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Browser lands here after scheduler assign; sets cookies then redirects to workbench. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const token = String(url.searchParams.get("h") || "").trim();
  if (!token) {
    return new Response("缺少 handoff", { status: 400 });
  }
  const handoff = takeSchedulerHandoff(token);
  if (!handoff) {
    return new Response("handoff 无效或已过期，请从 OPC 重新打开", {
      status: 410,
    });
  }

  const headers = new Headers();
  headers.append("Set-Cookie", authCookieHeader(handoff.authToken));
  headers.append("Set-Cookie", handoff.opcSetCookie);
  headers.set("Location", handoff.redirectTo);
  headers.set("Cache-Control", "no-store");
  return new Response(null, { status: 302, headers });
}

import {
  authCookieHeader,
  clearAuthCookieHeader,
  findUser,
  mintAuthToken,
  readUserIdFromCookieHeader,
  verifyPassword,
  BUILTIN_USERS,
  OPC_DISPLAY_NAME,
} from "@/lib/auth";
import { isClientMode } from "@/lib/agentRoot";
import { clearOpcSessionCookieHeader } from "@/lib/opc/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const cookie = req.headers.get("cookie") ?? "";
  const clientCookie = cookie.split(";").some((s) => {
    const p = s.trim();
    return p === "skillagent.client=1" || p.startsWith("skillagent.client=1");
  });
  if (isClientMode() || clientCookie) {
    return Response.json({
      authenticated: true,
      clientMode: true,
      user: { id: "admin", displayName: "本地用户" },
    });
  }
  const userId = await readUserIdFromCookieHeader(req.headers.get("cookie"));
  if (!userId) {
    return Response.json({ authenticated: false, user: null });
  }
  const user = BUILTIN_USERS.find((u) => u.id === userId);
  return Response.json({
    authenticated: true,
    user: user
      ? { id: user.id, displayName: user.displayName }
      : {
          id: userId,
          displayName:
            userId === "opc" || userId.startsWith("opc-u-")
              ? OPC_DISPLAY_NAME
              : userId,
        },
  });
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      action?: string;
      username?: string;
      password?: string;
    };
    const action = body.action || "login";

    if (action === "logout") {
      const headers = new Headers({ "Content-Type": "application/json" });
      headers.append("Set-Cookie", clearAuthCookieHeader());
      headers.append("Set-Cookie", clearOpcSessionCookieHeader());
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers,
      });
    }

    if (action === "login") {
      const user = findUser(String(body.username || ""));
      if (!user || !verifyPassword(user, String(body.password || ""))) {
        return Response.json({ error: "用户名或密码错误" }, { status: 401 });
      }
      const token = await mintAuthToken(user.id);
      return new Response(
        JSON.stringify({
          ok: true,
          user: { id: user.id, displayName: user.displayName },
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Set-Cookie": authCookieHeader(token),
          },
        },
      );
    }

    return Response.json({ error: `未知 action: ${action}` }, { status: 400 });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { AUTH_COOKIE, parseAuthToken } from "@/lib/auth";

const PUBLIC_PREFIXES = [
  "/login",
  "/api/auth",
  "/task",
  "/capability",
  "/health",
  "/api/opc/config",
  "/api/opc/session",
  // Scheduler → Worker handoff (HMAC auth inside the route)
  "/api/opc/scheduler/accept",
  "/api/opc/scheduler/enter",
  // Tab close / presence (OPC session checked inside the route)
  "/api/opc/scheduler/leave",
  "/api/opc/scheduler/presence",
  // Father office monitors: signed stage preview thumbnails
  "/api/opc/scheduler/live-preview",
  // Father admin: signed worker config snapshot (no secrets)
  "/api/opc/scheduler/info",
  // Father → Worker: signed per-machine LLM overlay push
  "/api/opc/scheduler/llm-config",
  // Editor/preview assets are same-origin proxied; auth is enforced by case isolation.
  "/img2-editor",
  "/case",
  "/vendor",
  "/_next",
  "/favicon.ico",
];
export const CLIENT_COOKIE = "skillagent.client";

function isPublic(pathname: string): boolean {
  return PUBLIC_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}

/** Prefer runtime env / cookie so desktop build does not bake CLIENT_MODE into web middleware. */
function isClientMode(req: NextRequest): boolean {
  if (req.cookies.get(CLIENT_COOKIE)?.value === "1") return true;
  const v = String(
    process.env["SKILLAGENT_CLIENT_MODE"] || process.env["CLIENT_MODE"] || "",
  )
    .trim()
    .toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Desktop client: single-user, skip login
  if (isClientMode(req)) {
    if (pathname === "/login" || pathname.startsWith("/login/")) {
      return NextResponse.redirect(new URL("/", req.url));
    }
    const res = NextResponse.next();
    res.headers.set("x-skillagent-user", "admin");
    return res;
  }

  if (isPublic(pathname)) {
    if (pathname === "/login" || pathname.startsWith("/login/")) {
      const token = req.cookies.get(AUTH_COOKIE)?.value;
      if (token && (await parseAuthToken(token))) {
        return NextResponse.redirect(new URL("/", req.url));
      }
    }
    return NextResponse.next();
  }

  const token = req.cookies.get(AUTH_COOKIE)?.value;
  const userId = await parseAuthToken(token);
  if (!userId) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "未登录" }, { status: 401 });
    }
    const login = new URL("/login", req.url);
    login.searchParams.set("next", pathname);
    return NextResponse.redirect(login);
  }

  const res = NextResponse.next();
  res.headers.set("x-skillagent-user", userId);
  return res;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico)$).*)",
  ],
};

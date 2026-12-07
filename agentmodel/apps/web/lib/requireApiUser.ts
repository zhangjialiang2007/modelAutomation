import { cookies } from "next/headers";
import { AUTH_COOKIE, parseAuthToken, type Img2UserId } from "@/lib/auth";
import { isClientMode } from "@/lib/agentRoot";

const CLIENT_COOKIE = "skillagent.client";

function tokenFromCookieHeader(header: string | null): string | null {
  if (!header) return null;
  const raw = header
    .split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(`${AUTH_COOKIE}=`));
  if (!raw) return null;
  return decodeURIComponent(raw.slice(AUTH_COOKIE.length + 1));
}

function hasClientCookie(header: string | null): boolean {
  if (!header) return false;
  return header.split(";").some((s) => {
    const p = s.trim();
    return p === `${CLIENT_COOKIE}=1` || p.startsWith(`${CLIENT_COOKIE}=1`);
  });
}

/** Resolve logged-in user from request cookie (API routes). */
export async function requireApiUser(req?: Request): Promise<Img2UserId> {
  if (isClientMode() || hasClientCookie(req?.headers.get("cookie") ?? null)) {
    return "admin";
  }
  try {
    const jar = await cookies();
    if (jar.get(CLIENT_COOKIE)?.value === "1") return "admin";
  } catch {
    /* ignore */
  }
  const fromReq = await parseAuthToken(
    tokenFromCookieHeader(req?.headers.get("cookie") ?? null),
  );
  if (fromReq) return fromReq;
  try {
    const jar = await cookies();
    const user = await parseAuthToken(jar.get(AUTH_COOKIE)?.value);
    if (user) return user;
  } catch {
    /* ignore */
  }
  throw new Error("未登录");
}

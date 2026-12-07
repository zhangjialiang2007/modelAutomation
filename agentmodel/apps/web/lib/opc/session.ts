import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { OpcBinding } from "./bindings";

export const OPC_SESSION_COOKIE = "skillagent.opc";

export type OpcSessionPayload = {
  sid: string;
  taskId: string;
  companyId: string;
  opcUserId: string;
  exp: number;
};

function secret(): string {
  return (
    process.env.OPC_SESSION_SECRET ||
    process.env.AUTH_SECRET ||
    process.env.NEXTAUTH_SECRET ||
    "skillagent-opc-session-dev-secret"
  );
}

/** Only mark Secure when the public origin is https — LAN workers use http://10.x. */
function cookieSecureFlag(): string {
  if (process.env.COOKIE_SECURE === "1") return "; Secure";
  if (process.env.COOKIE_SECURE === "0") return "";
  const origin = String(process.env.SERVICE_ORIGIN || "").trim().toLowerCase();
  if (origin.startsWith("https://")) return "; Secure";
  return "";
}

function b64url(buf: Buffer): string {
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function fromB64url(s: string): Buffer {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const pad = b64.length % 4 === 0 ? "" : "=".repeat(4 - (b64.length % 4));
  return Buffer.from(b64 + pad, "base64");
}

function sign(body: string): string {
  return createHmac("sha256", secret()).update(body, "utf8").digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

/** Default 8h, matching quotation-service guidance. */
export function mintOpcSessionCookie(
  binding: Pick<OpcBinding, "taskId" | "companyId" | "opcUserId">,
  ttlMs = 8 * 3600 * 1000,
): { token: string; payload: OpcSessionPayload; header: string } {
  const payload: OpcSessionPayload = {
    sid: randomBytes(16).toString("hex"),
    taskId: binding.taskId,
    companyId: binding.companyId,
    opcUserId: binding.opcUserId,
    exp: Date.now() + ttlMs,
  };
  const body = b64url(Buffer.from(JSON.stringify(payload), "utf8"));
  const token = `${body}.${sign(body)}`;
  const maxAge = Math.floor(ttlMs / 1000);
  const header = `${OPC_SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${cookieSecureFlag()}`;
  return { token, payload, header };
}

export function clearOpcSessionCookieHeader(): string {
  return `${OPC_SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${cookieSecureFlag()}`;
}

export function parseOpcSessionToken(
  token: string | undefined | null,
): OpcSessionPayload | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!safeEqual(sign(body), sig)) return null;
  try {
    const payload = JSON.parse(fromB64url(body).toString("utf8")) as OpcSessionPayload;
    if (
      !payload?.taskId ||
      !payload.companyId ||
      !payload.opcUserId ||
      !Number.isFinite(payload.exp) ||
      Date.now() > payload.exp
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function readOpcSessionFromCookieHeader(
  cookieHeader: string | null,
): OpcSessionPayload | null {
  if (!cookieHeader) return null;
  const match = cookieHeader
    .split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(`${OPC_SESSION_COOKIE}=`));
  if (!match) return null;
  const raw = decodeURIComponent(match.slice(OPC_SESSION_COOKIE.length + 1));
  return parseOpcSessionToken(raw);
}

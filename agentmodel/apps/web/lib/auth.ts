export const IMG2_BUILTIN_USER_IDS = ["admin", "test", "opc"] as const;
/** @deprecated 用 IMG2_BUILTIN_USER_IDS；OPC 真人另有 opc-u-<hash> */
export const IMG2_USER_IDS = IMG2_BUILTIN_USER_IDS;
export type Img2BuiltinUserId = (typeof IMG2_BUILTIN_USER_IDS)[number];
/** 含 OPC 按人拆分的本地工作区 id：opc-u-<12hex> */
export type Img2UserId = Img2BuiltinUserId | `opc-u-${string}`;

const OPC_U_RE = /^opc-u-[a-f0-9]{12}$/;

export type AuthUser = {
  id: Img2BuiltinUserId;
  displayName: string;
  password: string;
};

/** Built-in accounts (MVP). Override via AUTH_ADMIN_PASSWORD / AUTH_TEST_PASSWORD.
 * `opc` / `opc-u-*` 为票据登录，不可密码登录。 */
export const BUILTIN_USERS: AuthUser[] = [
  {
    id: "admin",
    displayName: "管理员",
    password: process.env.AUTH_ADMIN_PASSWORD || "admin112233",
  },
  {
    id: "test",
    displayName: "测试账号",
    password: process.env.AUTH_TEST_PASSWORD || "test123",
  },
];

export const OPC_DISPLAY_NAME = "OPC 任务用户";

export function isOpcWorkspaceUser(userId: string): boolean {
  const id = String(userId || "")
    .trim()
    .toLowerCase();
  return id === "opc" || OPC_U_RE.test(id);
}

export const AUTH_COOKIE = "skillagent.auth";

function authSecret(): string {
  return (
    process.env.AUTH_SECRET ||
    process.env.NEXTAUTH_SECRET ||
    "skillagent-dev-auth-secret-change-me"
  );
}

export function assertUserId(raw: string): Img2UserId {
  const id = String(raw || "")
    .trim()
    .toLowerCase();
  if ((IMG2_BUILTIN_USER_IDS as readonly string[]).includes(id)) {
    return id as Img2BuiltinUserId;
  }
  if (OPC_U_RE.test(id)) {
    return id as `opc-u-${string}`;
  }
  throw new Error(`非法用户: ${raw}`);
}

export function findUser(username: string): AuthUser | undefined {
  const id = String(username || "")
    .trim()
    .toLowerCase();
  return BUILTIN_USERS.find((u) => u.id === id);
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i += 1) {
    out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return out === 0;
}

export function verifyPassword(user: AuthUser, password: string): boolean {
  return timingSafeEqualStr(user.password, String(password || ""));
}

function toBase64Url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]!);
  const b64 =
    typeof btoa === "function"
      ? btoa(bin)
      : Buffer.from(bytes).toString("base64");
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64UrlBytes(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const pad = b64.length % 4 === 0 ? "" : "=".repeat(4 - (b64.length % 4));
  const raw = b64 + pad;
  if (typeof atob === "function") {
    const bin = atob(raw);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(raw, "base64"));
}

function fromBase64Url(s: string): string {
  return new TextDecoder().decode(fromBase64UrlBytes(s));
}

async function sign(payload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(authSecret()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return toBase64Url(sig);
}

/** Cookie value: base64url(userId).base64url(exp).sig */
export async function mintAuthToken(
  userId: Img2UserId,
  ttlMs = 7 * 24 * 3600 * 1000,
): Promise<string> {
  const exp = Date.now() + ttlMs;
  const uB64 = toBase64Url(new TextEncoder().encode(userId));
  const expB64 = toBase64Url(new TextEncoder().encode(String(exp)));
  const body = `${uB64}.${expB64}`;
  const sig = await sign(body);
  return `${body}.${sig}`;
}

export async function parseAuthToken(
  token: string | undefined | null,
): Promise<Img2UserId | null> {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [uB64, expB64, sig] = parts;
  const body = `${uB64}.${expB64}`;
  const expect = await sign(body);
  if (!timingSafeEqualStr(sig, expect)) return null;
  let userId: string;
  let exp: number;
  try {
    userId = fromBase64Url(uB64);
    exp = Number(fromBase64Url(expB64));
  } catch {
    return null;
  }
  if (!Number.isFinite(exp) || Date.now() > exp) return null;
  try {
    return assertUserId(userId);
  } catch {
    return null;
  }
}

export async function readUserIdFromCookieHeader(
  cookieHeader: string | null,
): Promise<Img2UserId | null> {
  if (!cookieHeader) return null;
  const match = cookieHeader
    .split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(`${AUTH_COOKIE}=`));
  if (!match) return null;
  const raw = decodeURIComponent(match.slice(AUTH_COOKIE.length + 1));
  return parseAuthToken(raw);
}

/** Only Secure on https SERVICE_ORIGIN — http://10.x LAN must not set Secure. */
function cookieSecureFlag(): string {
  if (process.env.COOKIE_SECURE === "1") return "; Secure";
  if (process.env.COOKIE_SECURE === "0") return "";
  const origin = String(process.env.SERVICE_ORIGIN || "").trim().toLowerCase();
  if (origin.startsWith("https://")) return "; Secure";
  return "";
}

export function authCookieHeader(token: string, maxAgeSec = 7 * 24 * 3600): string {
  return `${AUTH_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${cookieSecureFlag()}`;
}

export function clearAuthCookieHeader(): string {
  return `${AUTH_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${cookieSecureFlag()}`;
}

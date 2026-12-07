/**
 * Prefer capturing ThingJS preview stills on the user's open browser
 * (WebGL already warm). Server Playwright remains the fallback.
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export const CLIENT_CAPTURE_SCHEMA = "img2thingjs.client-capture.v1" as const;
export const CLIENT_CAPTURE_REL = "reviews/client-capture-request.json";
export const CLIENT_PREVIEW_ALIVE_REL = "reviews/client-preview-alive.json";

/** How long the agent waits for the open preview tab to fulfill a request. */
export const CLIENT_CAPTURE_WAIT_MS = 35_000;
export const CLIENT_CAPTURE_POLL_MS = 400;
/** Preview must have heartbeated within this window or we skip straight to Playwright. */
export const CLIENT_PREVIEW_ALIVE_MAX_AGE_MS = 6_000;

export type ClientCaptureMode = "single" | "orbit";

export type ClientCaptureRequest = {
  schema: typeof CLIENT_CAPTURE_SCHEMA;
  id: string;
  case: string;
  mode: ClientCaptureMode;
  passId: string;
  /** single mode: relative path under case, e.g. renders/blockout.png */
  outRel?: string;
  /** orbit mode: basenames under renders/ */
  files?: string[];
  status: "pending" | "done" | "failed" | "cancelled";
  error?: string | null;
  source?: "client" | null;
  createdAt: string;
  updatedAt: string;
};

export const ORBIT_CAPTURE_FILES = [
  "review-top.png",
  "review-corner-front-right.png",
  "review-corner-front-left.png",
] as const;

export const ORBIT_CAPTURE_VIEWS = [
  "top",
  "corner-front-right",
  "corner-front-left",
] as const;

export function clientCaptureFullPath(caseDirPath: string): string {
  return path.join(caseDirPath, ...CLIENT_CAPTURE_REL.split("/"));
}

export function clientPreviewAliveFullPath(caseDirPath: string): string {
  return path.join(caseDirPath, ...CLIENT_PREVIEW_ALIVE_REL.split("/"));
}

/** Open preview tab calls this on an interval so the agent knows a client can capture. */
export function touchClientPreviewAlive(caseDirPath: string): void {
  const full = clientPreviewAliveFullPath(caseDirPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(
    full,
    `${JSON.stringify({ at: new Date().toISOString(), pidHint: "browser" }, null, 2)}\n`,
    "utf8",
  );
}

export function isClientPreviewAlive(
  caseDirPath: string,
  maxAgeMs = CLIENT_PREVIEW_ALIVE_MAX_AGE_MS,
): boolean {
  const full = clientPreviewAliveFullPath(caseDirPath);
  if (!fs.existsSync(full)) return false;
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as { at?: string };
    const t = Date.parse(String(raw?.at || ""));
    if (!Number.isFinite(t)) return false;
    return Date.now() - t <= maxAgeMs;
  } catch {
    return false;
  }
}

export function loadClientCaptureRequest(
  caseDirPath: string,
): ClientCaptureRequest | null {
  const full = clientCaptureFullPath(caseDirPath);
  if (!fs.existsSync(full)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as ClientCaptureRequest;
    if (!raw?.id || raw.schema !== CLIENT_CAPTURE_SCHEMA) return null;
    return raw;
  } catch {
    return null;
  }
}

function saveClientCaptureRequest(
  caseDirPath: string,
  req: ClientCaptureRequest,
): void {
  const full = clientCaptureFullPath(caseDirPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, `${JSON.stringify(req, null, 2)}\n`, "utf8");
}

export function createClientCaptureRequest(params: {
  caseDir: string;
  caseName: string;
  mode: ClientCaptureMode;
  passId: string;
  outRel?: string;
}): ClientCaptureRequest {
  const now = new Date().toISOString();
  const prev = loadClientCaptureRequest(params.caseDir);
  if (prev?.status === "pending") {
    saveClientCaptureRequest(params.caseDir, {
      ...prev,
      status: "cancelled",
      error: "superseded",
      updatedAt: now,
    });
  }
  const req: ClientCaptureRequest = {
    schema: CLIENT_CAPTURE_SCHEMA,
    id: randomUUID(),
    case: params.caseName,
    mode: params.mode,
    passId: params.passId || "blockout",
    outRel:
      params.mode === "single"
        ? params.outRel || `renders/${params.passId || "blockout"}.png`
        : undefined,
    files: params.mode === "orbit" ? [...ORBIT_CAPTURE_FILES] : undefined,
    status: "pending",
    error: null,
    source: null,
    createdAt: now,
    updatedAt: now,
  };
  saveClientCaptureRequest(params.caseDir, req);
  return req;
}

export function peekPendingClientCapture(
  caseDirPath: string,
): ClientCaptureRequest | null {
  const req = loadClientCaptureRequest(caseDirPath);
  if (!req || req.status !== "pending") return null;
  const age = Date.now() - Date.parse(req.createdAt);
  // Stale requests: mark failed so a stuck tab does not forever claim work.
  if (Number.isFinite(age) && age > CLIENT_CAPTURE_WAIT_MS + 15_000) {
    const next: ClientCaptureRequest = {
      ...req,
      status: "failed",
      error: "stale-timeout",
      updatedAt: new Date().toISOString(),
    };
    saveClientCaptureRequest(caseDirPath, next);
    return null;
  }
  return req;
}

function decodeDataUrlOrBase64(raw: string): Buffer {
  const s = String(raw || "").trim();
  const m = s.match(/^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/i);
  const b64 = m ? m[1] : s.replace(/\s+/g, "");
  return Buffer.from(b64, "base64");
}

/**
 * Client upload: write PNG bytes into case renders/.
 * `images` keys are basenames (review-top.png) or relative renders/… paths.
 */
export function completeClientCapture(params: {
  caseDir: string;
  requestId: string;
  images: Record<string, Buffer | string>;
}): ClientCaptureRequest {
  const req = loadClientCaptureRequest(params.caseDir);
  if (!req || req.id !== params.requestId) {
    throw new Error("client-capture 请求不存在或 id 不匹配");
  }
  if (req.status !== "pending") {
    throw new Error(`client-capture 状态不是 pending（${req.status}）`);
  }

  const renders = path.join(params.caseDir, "renders");
  fs.mkdirSync(renders, { recursive: true });

  const expected =
    req.mode === "orbit"
      ? (req.files || [...ORBIT_CAPTURE_FILES])
      : [path.basename(req.outRel || "capture.png")];

  const written: string[] = [];
  for (const name of expected) {
    const keyCandidates = [
      name,
      `renders/${name}`,
      name.replace(/^renders\//, ""),
    ];
    let payload: Buffer | string | undefined;
    for (const k of keyCandidates) {
      if (params.images[k] != null) {
        payload = params.images[k];
        break;
      }
    }
    if (payload == null) {
      throw new Error(`缺少截图: ${name}`);
    }
    const buf =
      typeof payload === "string" ? decodeDataUrlOrBase64(payload) : payload;
    if (buf.length < 1_000) {
      throw new Error(`截图过小: ${name} (${buf.length}B)`);
    }
    const dest =
      req.mode === "single" && req.outRel
        ? path.join(params.caseDir, ...req.outRel.replace(/\\/g, "/").split("/"))
        : path.join(renders, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buf);
    written.push(name);
  }

  if (req.mode === "orbit") {
    for (const name of ORBIT_CAPTURE_FILES) {
      const full = path.join(renders, name);
      if (!fs.existsSync(full) || fs.statSync(full).size < 2_000) {
        throw new Error(`client orbit 缺 ${name}`);
      }
    }
  }

  const next: ClientCaptureRequest = {
    ...req,
    status: "done",
    source: "client",
    error: null,
    updatedAt: new Date().toISOString(),
  };
  saveClientCaptureRequest(params.caseDir, next);
  void written;
  return next;
}

export function failClientCapture(params: {
  caseDir: string;
  requestId?: string;
  error: string;
}): void {
  const req = loadClientCaptureRequest(params.caseDir);
  if (!req) return;
  if (params.requestId && req.id !== params.requestId) return;
  if (req.status !== "pending") return;
  saveClientCaptureRequest(params.caseDir, {
    ...req,
    status: "failed",
    error: params.error,
    updatedAt: new Date().toISOString(),
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Block until client preview fulfills the pending request, or timeout. */
export async function awaitClientCapture(params: {
  caseDir: string;
  requestId: string;
  timeoutMs?: number;
}): Promise<{ ok: boolean; request: ClientCaptureRequest | null; error?: string }> {
  const timeoutMs = params.timeoutMs ?? CLIENT_CAPTURE_WAIT_MS;
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const req = loadClientCaptureRequest(params.caseDir);
    if (!req || req.id !== params.requestId) {
      return { ok: false, request: req, error: "request-missing" };
    }
    if (req.status === "done") return { ok: true, request: req };
    if (req.status === "failed" || req.status === "cancelled") {
      return {
        ok: false,
        request: req,
        error: req.error || req.status,
      };
    }
    await sleep(CLIENT_CAPTURE_POLL_MS);
  }
  failClientCapture({
    caseDir: params.caseDir,
    requestId: params.requestId,
    error: "wait-timeout",
  });
  return { ok: false, request: loadClientCaptureRequest(params.caseDir), error: "wait-timeout" };
}

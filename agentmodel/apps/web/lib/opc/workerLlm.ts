import fs from "node:fs";
import path from "node:path";
import { resolveAgentRoot } from "@/lib/agentRoot";

export type WorkerLlmOverlay = {
  baseURL?: string;
  apiKey?: string;
  model?: string;
  updatedAt?: string | null;
};

function overlayPath(): string {
  return path.join(resolveAgentRoot(), "data", "worker-llm.json");
}

export function readWorkerLlmOverlay(): WorkerLlmOverlay | null {
  try {
    const raw = fs.readFileSync(overlayPath(), "utf8");
    const parsed = JSON.parse(raw) as WorkerLlmOverlay | null;
    if (!parsed || typeof parsed !== "object") return null;
    return {
      baseURL: String(parsed.baseURL || "").trim() || undefined,
      apiKey: String(parsed.apiKey || "").trim() || undefined,
      model: String(parsed.model || "").trim() || undefined,
      updatedAt: parsed.updatedAt ?? null,
    };
  } catch {
    return null;
  }
}

/** Persist Father-pushed / heartbeat llm overlay. null clears file. */
export function writeWorkerLlmOverlay(
  llm: WorkerLlmOverlay | null | undefined,
): void {
  const file = overlayPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!llm) {
    try {
      fs.unlinkSync(file);
    } catch {
      /* ignore */
    }
    return;
  }
  const next: WorkerLlmOverlay = {
    baseURL: String(llm.baseURL || "").trim() || undefined,
    apiKey: String(llm.apiKey || "").trim() || undefined,
    model: String(llm.model || "").trim() || undefined,
    updatedAt: llm.updatedAt ?? new Date().toISOString(),
  };
  if (!next.baseURL && !next.apiKey && !next.model) {
    try {
      fs.unlinkSync(file);
    } catch {
      /* ignore */
    }
    return;
  }
  fs.writeFileSync(file, JSON.stringify(next, null, 2), "utf8");
}

export function applySchedulerLlmPayload(payload: unknown): void {
  if (payload === null) {
    writeWorkerLlmOverlay(null);
    return;
  }
  if (!payload || typeof payload !== "object") return;
  const o = payload as Record<string, unknown>;
  writeWorkerLlmOverlay({
    baseURL: typeof o.baseURL === "string" ? o.baseURL : undefined,
    apiKey: typeof o.apiKey === "string" ? o.apiKey : undefined,
    model: typeof o.model === "string" ? o.model : undefined,
    updatedAt:
      typeof o.updatedAt === "string" || o.updatedAt === null
        ? (o.updatedAt as string | null)
        : undefined,
  });
}

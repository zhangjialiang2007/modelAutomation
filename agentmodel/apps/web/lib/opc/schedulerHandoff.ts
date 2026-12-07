import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { resolveAgentRoot } from "@/lib/agentRoot";

export type SchedulerHandoff = {
  taskId: string;
  redirectTo: string;
  authToken: string;
  opcSetCookie: string;
  exp: number;
};

/** Survive Worker restart; long enough for queue → open. */
const DEFAULT_TTL_MS = 24 * 60 * 60_000;

type Bag = Record<string, SchedulerHandoff>;

declare global {
  // eslint-disable-next-line no-var
  var __schedulerHandoffsMem: Bag | undefined;
}

function storePath(): string {
  return path.join(resolveAgentRoot(), "data", "scheduler-handoffs.json");
}

function loadBag(): Bag {
  if (globalThis.__schedulerHandoffsMem) {
    return globalThis.__schedulerHandoffsMem;
  }
  try {
    const raw = fs.readFileSync(storePath(), "utf8");
    const parsed = JSON.parse(raw) as Bag;
    globalThis.__schedulerHandoffsMem =
      parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    globalThis.__schedulerHandoffsMem = {};
  }
  return globalThis.__schedulerHandoffsMem;
}

function saveBag(bag: Bag): void {
  globalThis.__schedulerHandoffsMem = bag;
  const file = storePath();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(bag), "utf8");
    fs.renameSync(tmp, file);
  } catch (err) {
    console.warn(
      "[scheduler-handoff] persist failed:",
      err instanceof Error ? err.message : err,
    );
  }
}

function prune(bag: Bag, now = Date.now()): Bag {
  let changed = false;
  for (const [k, v] of Object.entries(bag)) {
    if (!v || typeof v.exp !== "number" || v.exp <= now) {
      delete bag[k];
      changed = true;
    }
  }
  if (changed) saveBag(bag);
  return bag;
}

export function putSchedulerHandoff(
  data: Omit<SchedulerHandoff, "exp"> & { ttlMs?: number },
): string {
  const bag = prune(loadBag());
  const token = randomBytes(18).toString("base64url");
  bag[token] = {
    taskId: data.taskId,
    redirectTo: data.redirectTo,
    authToken: data.authToken,
    opcSetCookie: data.opcSetCookie,
    exp: Date.now() + (data.ttlMs ?? DEFAULT_TTL_MS),
  };
  saveBag(bag);
  return token;
}

export function takeSchedulerHandoff(token: string): SchedulerHandoff | null {
  const key = String(token || "").trim();
  if (!key) return null;
  const bag = prune(loadBag());
  const hit = bag[key];
  if (!hit) return null;
  delete bag[key];
  saveBag(bag);
  if (hit.exp <= Date.now()) return null;
  return hit;
}

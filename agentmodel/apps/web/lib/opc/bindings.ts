import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveAgentRoot } from "@/lib/agentRoot";

/** Legacy shared bucket（旧案兼容）；新 OPC 用户用 opc-u-<hash> 独立目录。 */
export const OPC_LOCAL_USER = "opc" as const;

/** 本地工作区 owner：admin / test / opc / opc-u-<12 hex> */
export type OpcLocalUserId = typeof OPC_LOCAL_USER | `opc-u-${string}`;

const OPC_U_RE = /^opc-u-[a-f0-9]{12}$/;

export function isOpcLocalUserId(userId: string): boolean {
  const id = String(userId || "")
    .trim()
    .toLowerCase();
  return id === OPC_LOCAL_USER || OPC_U_RE.test(id);
}

/**
 * 每个 OPC 真人用户一个稳定本地工作区目录：workspace/opc-u-<hash>/
 * 同一人多任务共用该目录，不同人互不可见。
 */
export function localUserIdForOpcUser(opcUserId: string): OpcLocalUserId {
  const raw = String(opcUserId || "").trim();
  if (!raw) return OPC_LOCAL_USER;
  const hash = createHash("sha256").update(`opc-user:${raw}`, "utf8").digest("hex");
  return `opc-u-${hash.slice(0, 12)}`;
}

export type OpcBinding = {
  taskId: string;
  companyId: string;
  opcUserId: string;
  companyName?: string | null;
  audience: string;
  /** Deterministic local case under workspace/<localUserId>/ */
  caseName: string;
  localUserId: OpcLocalUserId;
  taskTitle?: string;
  createdAt: string;
  updatedAt: string;
  /** Last successfully synced GLB content hash */
  lastGlbSha256?: string | null;
  /** Monotonic version for model:glb logical key */
  glbVersion: number;
  lastSyncAt?: string | null;
  lastSyncError?: string | null;
  /** 材质完成后自动 template-artifacts 的时间（不置 OPC done） */
  autoArtifactsSyncedAt?: string | null;
  /**
   * 首次自动回传后，工作区已执行过「关页」确认。
   * 有 synced、无 closed → 前端应关页一次；已 closed → 再进不关。
   */
  autoClosedAt?: string | null;
  /** 手动 template-completion 成功、OPC 任务已 done 的时间 */
  opcCompletedAt?: string | null;
};

type Store = { byTaskId: Record<string, OpcBinding> };

function storePath(): string {
  return path.join(resolveAgentRoot(), "data", "opc", "bindings.json");
}

function readStore(): Store {
  const p = storePath();
  if (!fs.existsSync(p)) return { byTaskId: {} };
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Store;
    if (!raw || typeof raw !== "object" || !raw.byTaskId) return { byTaskId: {} };
    return raw;
  } catch {
    return { byTaskId: {} };
  }
}

function writeStore(store: Store): void {
  const p = storePath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), "utf8");
  fs.renameSync(tmp, p);
}

/** UUID → valid case name (1–64, allowed charset). */
export function caseNameForTaskId(taskId: string): string {
  const id = String(taskId || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  const base = `opc-${id || "task"}`.slice(0, 64);
  if (!/^[\p{L}\p{N}](?:[\p{L}\p{N}._-]{0,62}[\p{L}\p{N}])?$/u.test(base)) {
    return `opc-task-${Date.now()}`.slice(0, 64);
  }
  return base;
}

export function getBinding(taskId: string): OpcBinding | null {
  const id = String(taskId || "").trim();
  if (!id) return null;
  return readStore().byTaskId[id] || null;
}

export function listBindings(): OpcBinding[] {
  return Object.values(readStore().byTaskId);
}

export function getBindingByCase(caseName: string): OpcBinding | null {
  const name = String(caseName || "").trim().toLowerCase();
  if (!name) return null;
  return (
    listBindings().find(
      (b) => b.caseName.toLowerCase() === name && isOpcLocalUserId(b.localUserId),
    ) || null
  );
}

export function upsertBinding(
  input: Omit<OpcBinding, "createdAt" | "updatedAt" | "glbVersion" | "caseName" | "localUserId"> & {
    caseName?: string;
    glbVersion?: number;
    localUserId?: OpcLocalUserId;
  },
): OpcBinding {
  const store = readStore();
  const now = new Date().toISOString();
  const prev = store.byTaskId[input.taskId];
  const derived = localUserIdForOpcUser(input.opcUserId);
  const next: OpcBinding = {
    taskId: input.taskId,
    companyId: input.companyId,
    opcUserId: input.opcUserId,
    companyName: input.companyName ?? prev?.companyName ?? null,
    audience: input.audience,
    caseName: input.caseName || prev?.caseName || caseNameForTaskId(input.taskId),
    // 按 OPC 真人用户拆独立工作区；显式传入可覆盖
    localUserId: input.localUserId || derived,
    taskTitle: input.taskTitle ?? prev?.taskTitle,
    createdAt: prev?.createdAt || now,
    updatedAt: now,
    lastGlbSha256: prev?.lastGlbSha256 ?? null,
    glbVersion: input.glbVersion ?? prev?.glbVersion ?? 0,
    lastSyncAt: prev?.lastSyncAt ?? null,
    lastSyncError: prev?.lastSyncError ?? null,
    autoArtifactsSyncedAt: prev?.autoArtifactsSyncedAt ?? null,
    autoClosedAt: prev?.autoClosedAt ?? null,
    opcCompletedAt: prev?.opcCompletedAt ?? null,
  };
  store.byTaskId[input.taskId] = next;
  writeStore(store);
  return next;
}

export function patchBinding(
  taskId: string,
  patch: Partial<
    Pick<
      OpcBinding,
      | "lastGlbSha256"
      | "glbVersion"
      | "lastSyncAt"
      | "lastSyncError"
      | "taskTitle"
      | "autoArtifactsSyncedAt"
      | "autoClosedAt"
      | "opcCompletedAt"
    >
  >,
): OpcBinding | null {
  const store = readStore();
  const prev = store.byTaskId[taskId];
  if (!prev) return null;
  const next: OpcBinding = {
    ...prev,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  store.byTaskId[taskId] = next;
  writeStore(store);
  return next;
}

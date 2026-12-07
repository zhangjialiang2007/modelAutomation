import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { resolveAgentRoot } from "@/lib/agentRoot";

export const MAX_CONCURRENT = 2;
export const ETA_MIN_PER_TASK = 15;

/** 排队等待：关页后多久未心跳视为取消排队 */
export const WAITING_HEARTBEAT_TTL_MS = 25_000;
/** 执行占槽：长时间无心跳才清（崩溃兜底）；正常由前端 busy 期间续心跳 + 结束 release */
export const RUNNING_HEARTBEAT_TTL_MS = 90 * 60_000;
/** @deprecated 兼容旧名：等同 waiting TTL */
export const HEARTBEAT_TTL_MS = WAITING_HEARTBEAT_TTL_MS;

export type QueueRunning = {
  id: string;
  caseName: string;
  userId: string;
  startedAt: string;
  lastHeartbeatAt: string;
};

export type QueueWaiting = {
  id: string;
  caseName: string;
  userId: string;
  enqueuedAt: string;
  confirmed: boolean;
  lastHeartbeatAt: string;
};

type QueueState = {
  running: QueueRunning[];
  waiting: QueueWaiting[];
};

export type QueueView = {
  state: "idle" | "need_confirm" | "waiting" | "running" | "granted";
  ahead: number;
  etaMin: number;
  position: number | null;
  ticketId: string | null;
  runningCount: number;
  waitingCount: number;
  running: Array<{ caseName: string; userId: string; startedAt: string }>;
  waiting: Array<{
    caseName: string;
    userId: string;
    confirmed: boolean;
    enqueuedAt: string;
  }>;
};

/** 本机开发可设 MODELING_QUEUE_DISABLED=1：不占槽、不弹排队蒙版。 */
export function isModelingQueueDisabled(): boolean {
  const v = String(process.env.MODELING_QUEUE_DISABLED || "")
    .trim()
    .toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

function bypassGrantedView(
  caseName: string,
  userId: string,
): QueueView & { granted: true } {
  const key = String(caseName || "")
    .trim()
    .toLowerCase();
  return {
    state: "granted",
    ahead: 0,
    etaMin: 0,
    position: 0,
    ticketId: `bypass:${key}:${userId}`,
    runningCount: 0,
    waitingCount: 0,
    running: [],
    waiting: [],
    granted: true,
  };
}

function statePath(): string {
  return path.join(resolveAgentRoot(), "data", "modeling-queue", "state.json");
}

function emptyState(): QueueState {
  return { running: [], waiting: [] };
}

function readState(): QueueState {
  const p = statePath();
  if (!fs.existsSync(p)) return emptyState();
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as QueueState;
    if (!raw || !Array.isArray(raw.running) || !Array.isArray(raw.waiting)) {
      return emptyState();
    }
    return {
      running: raw.running.filter(Boolean),
      waiting: raw.waiting.filter(Boolean),
    };
  } catch {
    return emptyState();
  }
}

function writeState(state: QueueState): void {
  const p = statePath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
  fs.renameSync(tmp, p);
}

function nowIso(): string {
  return new Date().toISOString();
}

function pruneExpired(state: QueueState, now = Date.now()): QueueState {
  const okHb = (iso: string, ttl: number) => {
    const t = Date.parse(iso);
    return Number.isFinite(t) && now - t <= ttl;
  };
  return {
    // 执行中槽位不能用短 TTL，否则 25s 无心跳会被清掉，出现「同时跑 3 个」
    running: state.running.filter((r) =>
      okHb(r.lastHeartbeatAt, RUNNING_HEARTBEAT_TTL_MS),
    ),
    waiting: state.waiting.filter((w) =>
      okHb(w.lastHeartbeatAt, WAITING_HEARTBEAT_TTL_MS),
    ),
  };
}

function withLock<T>(fn: (state: QueueState) => T): T {
  // 单进程 Next 下用同步读写足够；prune 后写回
  const state = pruneExpired(readState());
  const result = fn(state);
  writeState(state);
  return result;
}

function caseKey(caseName: string): string {
  return String(caseName || "")
    .trim()
    .toLowerCase();
}

function findRunning(state: QueueState, caseName: string, userId?: string) {
  const key = caseKey(caseName);
  return state.running.find(
    (r) =>
      caseKey(r.caseName) === key &&
      (!userId || r.userId === userId),
  );
}

function findWaiting(state: QueueState, caseName: string, userId?: string) {
  const key = caseKey(caseName);
  return state.waiting.find(
    (w) =>
      caseKey(w.caseName) === key &&
      (!userId || w.userId === userId),
  );
}

function aheadOfWaiting(state: QueueState, ticket: QueueWaiting): number {
  const idx = state.waiting.findIndex((w) => w.id === ticket.id);
  if (idx < 0) return state.waiting.length;
  // 前方 = 已占用槽位缺口对应的等待 + 自己前面的 confirmed 等待
  // 展示用：自己前面的 waiting 条数 + max(0, MAX - free slots conceptually)
  // 简化：前方任务数 = running 已满时，自己前面的 waiting 数量；若 running 有空位，队首可立刻上
  const free = Math.max(0, MAX_CONCURRENT - state.running.length);
  if (free > 0 && idx === 0 && ticket.confirmed) return 0;
  // 需要等：前面已确认的 waiting + 占满的 running 中需要腾出的数量感
  // 用户文案「前方剩余 N 个任务」= 自己前面的 waiting 数 + 当前 running 数（都要先结束）
  // 更直观：ahead = idx（前面排队人数） + max(0, running.length - (free that would absorb?))
  // 约定：ahead = 排在自己前面的 waiting 人数 + 当前 running 人数（若自己还不能立刻 acquire）
  const canStartNow =
    state.running.length < MAX_CONCURRENT &&
    idx === 0 &&
    ticket.confirmed;
  if (canStartNow) return 0;
  return idx + state.running.length;
}

function viewFor(
  state: QueueState,
  caseName: string,
  userId: string,
  forced?: Partial<QueueView>,
): QueueView {
  const running = findRunning(state, caseName, userId);
  const waiting = findWaiting(state, caseName, userId);
  let ahead = 0;
  let position: number | null = null;
  let ticketId: string | null = null;
  let qState: QueueView["state"] = "idle";

  if (running) {
    qState = "running";
    ticketId = running.id;
    ahead = 0;
    position = 0;
  } else if (waiting) {
    ticketId = waiting.id;
    const idx = state.waiting.findIndex((w) => w.id === waiting.id);
    position = idx >= 0 ? idx + 1 : null;
    ahead = aheadOfWaiting(state, waiting);
    qState = waiting.confirmed
      ? ahead === 0
        ? "granted"
        : "waiting"
      : "need_confirm";
  }

  return {
    state: forced?.state ?? qState,
    ahead: forced?.ahead ?? ahead,
    etaMin: (forced?.ahead ?? ahead) * ETA_MIN_PER_TASK,
    position: forced?.position ?? position,
    ticketId: forced?.ticketId ?? ticketId,
    runningCount: state.running.length,
    waitingCount: state.waiting.length,
    running: state.running.map((r) => ({
      caseName: r.caseName,
      userId: r.userId,
      startedAt: r.startedAt,
    })),
    waiting: state.waiting.map((w) => ({
      caseName: w.caseName,
      userId: w.userId,
      confirmed: w.confirmed,
      enqueuedAt: w.enqueuedAt,
    })),
  };
}

export function getQueueStatus(caseName: string, userId: string): QueueView {
  if (isModelingQueueDisabled()) {
    return bypassGrantedView(caseName, userId);
  }
  return withLock((state) => viewFor(state, caseName, userId));
}

/**
 * 点「开始 AI 建模」：
 * - 已在 running → 返回 running
 * - 可立刻占槽 → granted（写入 running）
 * - 否则 → need_confirm（写入未确认 waiting 占位，便于算 ahead）
 */
export function requestSlot(
  caseName: string,
  userId: string,
): QueueView & { granted?: boolean; needConfirm?: boolean } {
  const name = String(caseName || "").trim();
  if (!name) throw new Error("缺少 case");
  if (isModelingQueueDisabled()) {
    return bypassGrantedView(name, userId);
  }

  return withLock((state) => {
    const existingRun = findRunning(state, name, userId);
    if (existingRun) {
      existingRun.lastHeartbeatAt = nowIso();
      return { ...viewFor(state, name, userId), granted: false };
    }
    const existingWait = findWaiting(state, name, userId);
    if (existingWait?.confirmed) {
      existingWait.lastHeartbeatAt = nowIso();
      const v = viewFor(state, name, userId);
      return {
        ...v,
        needConfirm: v.state === "need_confirm",
        granted: v.state === "granted",
      };
    }

    const free = MAX_CONCURRENT - state.running.length;
    const othersWaiting = state.waiting.filter(
      (w) => !(caseKey(w.caseName) === caseKey(name) && w.userId === userId),
    );
    // 有空位且没有别人在等 → 直接占槽
    if (free > 0 && othersWaiting.length === 0) {
      // 清掉未确认的旧票
      state.waiting = state.waiting.filter(
        (w) => !(caseKey(w.caseName) === caseKey(name) && w.userId === userId),
      );
      const ticket: QueueRunning = {
        id: randomUUID(),
        caseName: name,
        userId,
        startedAt: nowIso(),
        lastHeartbeatAt: nowIso(),
      };
      state.running.push(ticket);
      return {
        ...viewFor(state, name, userId, {
          state: "granted",
          ahead: 0,
          ticketId: ticket.id,
        }),
        granted: true,
      };
    }

    // 需要排队：写入/刷新未确认 waiting
    let ticket = existingWait;
    if (!ticket) {
      ticket = {
        id: randomUUID(),
        caseName: name,
        userId,
        enqueuedAt: nowIso(),
        confirmed: false,
        lastHeartbeatAt: nowIso(),
      };
      state.waiting.push(ticket);
    } else {
      ticket.confirmed = false;
      ticket.lastHeartbeatAt = nowIso();
    }
    const ahead = aheadOfWaiting(state, ticket);
    return {
      ...viewFor(state, name, userId, {
        state: "need_confirm",
        ahead,
        ticketId: ticket.id,
      }),
      needConfirm: true,
      granted: false,
    };
  });
}

export function confirmWait(caseName: string, userId: string): QueueView {
  const name = String(caseName || "").trim();
  if (isModelingQueueDisabled()) {
    return bypassGrantedView(name, userId);
  }
  return withLock((state) => {
    let ticket = findWaiting(state, name, userId);
    if (!ticket) {
      ticket = {
        id: randomUUID(),
        caseName: name,
        userId,
        enqueuedAt: nowIso(),
        confirmed: true,
        lastHeartbeatAt: nowIso(),
      };
      state.waiting.push(ticket);
    } else {
      ticket.confirmed = true;
      ticket.lastHeartbeatAt = nowIso();
    }
    // 若现在就能上 → 直接 promote
    const idx = state.waiting.findIndex((w) => w.id === ticket!.id);
    if (state.running.length < MAX_CONCURRENT && idx === 0) {
      state.waiting = state.waiting.filter((w) => w.id !== ticket!.id);
      const run: QueueRunning = {
        id: ticket.id,
        caseName: name,
        userId,
        startedAt: nowIso(),
        lastHeartbeatAt: nowIso(),
      };
      state.running.push(run);
      return viewFor(state, name, userId, {
        state: "granted",
        ahead: 0,
        ticketId: run.id,
      });
    }
    return viewFor(state, name, userId);
  });
}

export function cancelQueue(caseName: string, userId: string): QueueView {
  const name = String(caseName || "").trim();
  return withLock((state) => {
    state.waiting = state.waiting.filter(
      (w) => !(caseKey(w.caseName) === caseKey(name) && w.userId === userId),
    );
    // 仅取消排队时不强制踢 running（执行中的释放走 release）；关页可同时 release
    return viewFor(state, name, userId);
  });
}

export function heartbeat(
  caseName: string,
  userId: string,
): QueueView {
  const name = String(caseName || "").trim();
  return withLock((state) => {
    const run = findRunning(state, name, userId);
    if (run) run.lastHeartbeatAt = nowIso();
    const wait = findWaiting(state, name, userId);
    if (wait) wait.lastHeartbeatAt = nowIso();
    return viewFor(state, name, userId);
  });
}

/** 排队中轮到时：把队首 confirmed 的本 case 移入 running */
export function acquireSlot(
  caseName: string,
  userId: string,
): QueueView & { granted: boolean } {
  const name = String(caseName || "").trim();
  if (isModelingQueueDisabled()) {
    return bypassGrantedView(name, userId);
  }
  return withLock((state) => {
    const existing = findRunning(state, name, userId);
    if (existing) {
      existing.lastHeartbeatAt = nowIso();
      return { ...viewFor(state, name, userId), granted: true };
    }
    if (state.running.length >= MAX_CONCURRENT) {
      return { ...viewFor(state, name, userId), granted: false };
    }
    const wait = findWaiting(state, name, userId);
    if (!wait || !wait.confirmed) {
      return { ...viewFor(state, name, userId), granted: false };
    }
    const idx = state.waiting.findIndex((w) => w.id === wait.id);
    // 必须是队首（前面不能有别人）
    if (idx !== 0) {
      return { ...viewFor(state, name, userId), granted: false };
    }
    state.waiting = state.waiting.filter((w) => w.id !== wait.id);
    const run: QueueRunning = {
      id: wait.id,
      caseName: name,
      userId,
      startedAt: nowIso(),
      lastHeartbeatAt: nowIso(),
    };
    state.running.push(run);
    return {
      ...viewFor(state, name, userId, {
        state: "granted",
        ahead: 0,
        ticketId: run.id,
      }),
      granted: true,
    };
  });
}

export function releaseSlot(caseName: string, userId: string): QueueView {
  const name = String(caseName || "").trim();
  return withLock((state) => {
    state.running = state.running.filter(
      (r) => !(caseKey(r.caseName) === caseKey(name) && r.userId === userId),
    );
    state.waiting = state.waiting.filter(
      (w) => !(caseKey(w.caseName) === caseKey(name) && w.userId === userId),
    );
    return viewFor(state, name, userId);
  });
}

"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

export type TimelineItem =
  | {
      kind: "text";
      role: "user" | "assistant";
      text: string;
      images?: string[];
    }
  | { kind: "skill"; name: string }
  | { kind: "tool"; name: string; arguments: string; result?: string }
  | { kind: "status"; message: string }
  | { kind: "error"; message: string };

type LlmSettings = {
  apiKey: string;
  baseURL: string;
  model: string;
};

type AgentEvent =
  | { type: "session"; sessionId: string }
  | { type: "text_delta"; text: string }
  | { type: "skill_loaded"; name: string }
  | { type: "tool_call"; id: string; name: string; arguments: string }
  | { type: "tool_result"; id: string; name: string; result: string }
  | { type: "status"; message: string }
  | { type: "done"; sessionId: string }
  | { type: "error"; message: string };

export type CaseRunSnapshot = {
  caseName: string;
  busy: boolean;
  sessionId?: string;
  items: TimelineItem[];
  /** 项目列表用短状态 */
  statusLine: string;
  startedAt?: number;
  finishedAt?: number;
};

export type StartChatArgs = {
  caseName: string;
  message: string;
  images?: string[];
  sessionId?: string;
  llm: LlmSettings;
  autoPipeline: boolean;
  /** 启动前已拼好的时间线（含 user 气泡） */
  seedItems: TimelineItem[];
};

type AgentRunContextValue = {
  runs: Record<string, CaseRunSnapshot>;
  startChat: (args: StartChatArgs) => Promise<void>;
  cancelRun: (caseName: string) => void;
  patchRunItems: (
    caseName: string,
    updater: TimelineItem[] | ((prev: TimelineItem[]) => TimelineItem[]),
  ) => void;
  setRunSession: (caseName: string, sessionId: string | undefined) => void;
  /** 同步外部后台任务（如 OPC job）的 busy / statusLine，供重开页面与项目列表显示 */
  setRunStatus: (
    caseName: string,
    status: {
      busy?: boolean;
      statusLine?: string;
      sessionId?: string;
      finishedAt?: number;
    },
  ) => void;
  getRun: (caseName: string) => CaseRunSnapshot | undefined;
  isBusy: (caseName: string) => boolean;
};

const AgentRunContext = createContext<AgentRunContextValue | null>(null);

function applyEvent(
  items: TimelineItem[],
  event: AgentEvent,
): { items: TimelineItem[]; sessionId?: string; statusLine?: string } {
  switch (event.type) {
    case "session":
      return { items, sessionId: event.sessionId };
    case "text_delta": {
      const next = [...items];
      const last = next[next.length - 1];
      if (last?.kind === "text" && last.role === "assistant") {
        next[next.length - 1] = {
          ...last,
          text: last.text + event.text,
        };
        return { items: next };
      }
      return {
        items: [
          ...next,
          { kind: "text", role: "assistant", text: event.text },
        ],
      };
    }
    case "skill_loaded":
      return {
        items: [...items, { kind: "skill", name: event.name }],
        statusLine: `加载技能 ${event.name}`,
      };
    case "tool_call":
      return {
        items: [
          ...items,
          {
            kind: "tool",
            name: event.name,
            arguments: event.arguments,
          },
        ],
        statusLine: `工具 ${event.name}`,
      };
    case "tool_result": {
      const next = [...items];
      for (let i = next.length - 1; i >= 0; i--) {
        const item = next[i];
        if (
          item.kind === "tool" &&
          item.name === event.name &&
          item.result === undefined
        ) {
          next[i] = { ...item, result: event.result };
          break;
        }
      }
      return { items: next };
    }
    case "error":
      return {
        items: [...items, { kind: "error", message: event.message }],
        statusLine: `出错：${event.message.slice(0, 40)}`,
      };
    case "status":
      return {
        items: [...items, { kind: "status", message: event.message }],
        statusLine: event.message.slice(0, 80),
      };
    case "done":
      return { items, sessionId: event.sessionId, statusLine: "已完成" };
    default:
      return { items };
  }
}

function runKey(caseName: string) {
  return caseName?.trim() || "__none__";
}

function emptyRun(caseName: string): CaseRunSnapshot {
  return {
    caseName: runKey(caseName),
    busy: false,
    items: [],
    statusLine: "",
  };
}

export function AgentRunProvider({ children }: { children: ReactNode }) {
  const [runs, setRuns] = useState<Record<string, CaseRunSnapshot>>({});
  const controllersRef = useRef<Record<string, AbortController | null>>({});

  const patchCase = useCallback(
    (
      caseName: string,
      patch: Partial<CaseRunSnapshot> | ((prev: CaseRunSnapshot) => CaseRunSnapshot),
    ) => {
      const key = runKey(caseName);
      setRuns((prev) => {
        const cur = prev[key] ?? emptyRun(key);
        const next =
          typeof patch === "function" ? patch(cur) : { ...cur, ...patch, caseName: key };
        return { ...prev, [key]: next };
      });
    },
    [],
  );

  const patchRunItems = useCallback(
    (
      caseName: string,
      updater: TimelineItem[] | ((prev: TimelineItem[]) => TimelineItem[]),
    ) => {
      patchCase(caseName, (cur) => ({
        ...cur,
        items:
          typeof updater === "function" ? updater(cur.items) : updater,
      }));
    },
    [patchCase],
  );

  const setRunSession = useCallback(
    (caseName: string, sessionId: string | undefined) => {
      patchCase(caseName, { sessionId });
    },
    [patchCase],
  );

  const setRunStatus = useCallback(
    (
      caseName: string,
      status: {
        busy?: boolean;
        statusLine?: string;
        sessionId?: string;
        finishedAt?: number;
      },
    ) => {
      patchCase(caseName, status);
    },
    [patchCase],
  );

  const releaseModelingSlot = useCallback((caseName: string) => {
    const name = runKey(caseName);
    if (!name || name === "__none__") return;
    void fetch("/api/modeling-queue", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "release", case: name }),
    }).catch(() => undefined);
  }, []);

  // 建模执行中续心跳，避免占槽被短 TTL 误清导致超过 2 路并发
  useEffect(() => {
    const busyCases = Object.values(runs)
      .filter((r) => r.busy && r.caseName && r.caseName !== "__none__")
      .map((r) => r.caseName);
    if (!busyCases.length) return;
    const tick = () => {
      for (const name of busyCases) {
        void fetch("/api/modeling-queue", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "heartbeat", case: name }),
        }).catch(() => undefined);
      }
    };
    tick();
    const t = setInterval(tick, 8_000);
    return () => clearInterval(t);
  }, [runs]);

  const cancelRun = useCallback((caseName: string) => {
    const key = runKey(caseName);
    controllersRef.current[key]?.abort();
    controllersRef.current[key] = null;
    releaseModelingSlot(key);
    patchCase(key, (cur) => ({
      ...cur,
      busy: false,
      finishedAt: Date.now(),
      statusLine: cur.busy ? "已取消" : cur.statusLine,
      items: cur.busy
        ? [...cur.items, { kind: "error" as const, message: "已取消本次回复" }]
        : cur.items,
    }));
  }, [patchCase, releaseModelingSlot]);

  const startChat = useCallback(
    async (args: StartChatArgs) => {
      const caseName = runKey(args.caseName);
      // 同 case 已在跑：先取消再开（避免双流）
      if (controllersRef.current[caseName]) {
        controllersRef.current[caseName]?.abort();
        controllersRef.current[caseName] = null;
      }

      const controller = new AbortController();
      controllersRef.current[caseName] = controller;

      patchCase(caseName, {
        caseName,
        busy: true,
        sessionId: args.sessionId,
        items: args.seedItems,
        statusLine: "运行中…",
        startedAt: Date.now(),
        finishedAt: undefined,
      });

      try {
        let res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: args.message,
            sessionId: args.sessionId,
            llm: args.llm,
            images: (args.images || []).map((url) => ({ url })),
            caseName: args.caseName || undefined,
            autoPipeline: args.autoPipeline,
          }),
          signal: controller.signal,
        });

        if (!res.ok && res.status >= 500) {
          await new Promise((r) => setTimeout(r, 1500));
          if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
          res = await fetch("/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              message: args.message,
              sessionId: args.sessionId,
              llm: args.llm,
              images: (args.images || []).map((url) => ({ url })),
              caseName: args.caseName || undefined,
              autoPipeline: args.autoPipeline,
            }),
            signal: controller.signal,
          });
        }

        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(
            (data as { error?: string }).error ||
              `请求失败 (${res.status})`,
          );
        }

        const reader = res.body?.getReader();
        if (!reader) throw new Error("浏览器不支持流式响应");

        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const chunks = buffer.split("\n\n");
          buffer = chunks.pop() ?? "";

          for (const chunk of chunks) {
            const line = chunk
              .split("\n")
              .map((l) => l.trim())
              .find((l) => l.startsWith("data:"));
            if (!line) continue;
            const payload = line.slice(5).trim();
            if (!payload) continue;

            const event = JSON.parse(payload) as AgentEvent;
            patchCase(caseName, (cur) => {
              const applied = applyEvent(cur.items, event);
              return {
                ...cur,
                items: applied.items,
                sessionId: applied.sessionId ?? cur.sessionId,
                statusLine: applied.statusLine ?? cur.statusLine,
                busy: true,
              };
            });
          }
        }

        patchCase(caseName, (cur) => ({
          ...cur,
          busy: false,
          finishedAt: Date.now(),
          statusLine:
            cur.statusLine === "运行中…" || !cur.statusLine
              ? "已完成"
              : cur.statusLine,
        }));
        releaseModelingSlot(caseName);
      } catch (err) {
        if ((err as Error).name === "AbortError") {
          // cancelRun 已写过状态（含 release）
          return;
        }
        const msg = err instanceof Error ? err.message : String(err);
        const isConn =
          /Failed to fetch|NetworkError|Connection (?:was closed|reset)|aborted/i.test(
            msg,
          );
        if (isConn) {
          try {
            localStorage.setItem(
              "skillagent.lastFailedRequest",
              JSON.stringify({
                message: args.message,
                images: args.images || [],
                caseName: args.caseName,
                autoPipeline: args.autoPipeline,
                at: Date.now(),
              }),
            );
          } catch {
            /* ignore */
          }
        }
        patchCase(caseName, (cur) => ({
          ...cur,
          busy: false,
          finishedAt: Date.now(),
          statusLine: isConn ? "连接中断" : `出错：${msg.slice(0, 40)}`,
          items: [
            ...cur.items,
            {
              kind: "error",
              message: isConn
                ? `${msg}（流已断开，刷新后可点「重试上次请求」）`
                : msg,
            },
          ],
        }));
        releaseModelingSlot(caseName);
      } finally {
        if (controllersRef.current[caseName] === controller) {
          controllersRef.current[caseName] = null;
        }
      }
    },
    [patchCase, releaseModelingSlot],
  );

  const getRun = useCallback(
    (caseName: string) => runs[runKey(caseName)],
    [runs],
  );

  const isBusy = useCallback(
    (caseName: string) => Boolean(runs[runKey(caseName)]?.busy),
    [runs],
  );

  const value = useMemo(
    () => ({
      runs,
      startChat,
      cancelRun,
      patchRunItems,
      setRunSession,
      setRunStatus,
      getRun,
      isBusy,
    }),
    [
      runs,
      startChat,
      cancelRun,
      patchRunItems,
      setRunSession,
      setRunStatus,
      getRun,
      isBusy,
    ],
  );

  return (
    <AgentRunContext.Provider value={value}>{children}</AgentRunContext.Provider>
  );
}

export function useAgentRuns() {
  const ctx = useContext(AgentRunContext);
  if (!ctx) {
    throw new Error("useAgentRuns must be used within AgentRunProvider");
  }
  return ctx;
}

"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";

type Status = "boot" | "waiting" | "exchanging" | "done" | "error";

function TaskHandshakeInner() {
  const sp = useSearchParams();
  const taskId = (sp.get("taskId") || "").trim();
  const taskTitle = (sp.get("taskTitle") || "").trim();
  const [status, setStatus] = useState<Status>("boot");
  const [message, setMessage] = useState("正在准备与 OPC 交接…");

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let accepting = false;

    async function run() {
      if (!taskId) {
        setStatus("error");
        setMessage("缺少 taskId，请从 OPC 任务重新打开");
        return;
      }
      const opcWindow = window.opener;
      if (!opcWindow) {
        // Already have a session for this task? resume.
        try {
          const res = await fetch("/api/opc/session", { credentials: "same-origin" });
          const data = await res.json();
          if (
            data?.authenticated &&
            data?.binding?.taskId === taskId &&
            data?.binding?.caseName
          ) {
            const to = data.binding.caseExists
              ? `/work?case=${encodeURIComponent(data.binding.caseName)}`
              : `/?opcTask=${encodeURIComponent(taskId)}`;
            location.replace(to);
            return;
          }
        } catch {
          /* fall through */
        }
        setStatus("error");
        setMessage("请从 OPC 任务重新打开（需要保留窗口 opener）");
        return;
      }

      let configuredOrigin = "";
      try {
        const cfgRes = await fetch("/api/opc/config", { credentials: "same-origin" });
        const cfg = await cfgRes.json();
        if (!cfg?.opcOrigin || !cfg?.serviceOrigin) {
          setStatus("error");
          setMessage(cfg?.error || "服务未配置 OPC_ORIGIN / SERVICE_ORIGIN");
          return;
        }
        if (cfg.serviceOrigin !== location.origin) {
          setStatus("error");
          setMessage(
            `SERVICE_ORIGIN（${cfg.serviceOrigin}）与当前页面 Origin（${location.origin}）不一致`,
          );
          return;
        }
        configuredOrigin = cfg.opcOrigin;
      } catch {
        setStatus("error");
        setMessage("无法读取 OPC 配置");
        return;
      }

      function stop() {
        if (timer) clearInterval(timer);
        if (deadline) clearTimeout(deadline);
        window.removeEventListener("message", onMessage);
      }

      async function onMessage(event: MessageEvent) {
        if (cancelled) return;
        if (event.source !== opcWindow || event.origin !== configuredOrigin) return;
        const data = event.data as {
          kind?: string;
          taskId?: string;
          message?: string;
          audience?: string;
          ticket?: string;
          expiresAt?: string;
          exchangeUrl?: string;
        };
        if (data?.taskId !== taskId || accepting) return;
        if (data.kind === "opc-task-service-error") {
          stop();
          setStatus("error");
          setMessage(String(data.message || "OPC 授权失败"));
          return;
        }
        if (data.kind !== "opc-task-service-start") return;
        if (
          data.audience !== location.origin ||
          typeof data.ticket !== "string" ||
          !data.ticket ||
          !Number.isFinite(Date.parse(String(data.expiresAt))) ||
          Date.parse(String(data.expiresAt)) <= Date.now()
        ) {
          return;
        }
        let exchange: URL;
        try {
          exchange = new URL(String(data.exchangeUrl));
        } catch {
          return;
        }
        if (
          exchange.origin !== configuredOrigin ||
          exchange.username ||
          exchange.password ||
          exchange.search ||
          exchange.hash ||
          exchange.pathname !== "/api/opc/task-access-tickets/exchange"
        ) {
          return;
        }

        accepting = true;
        stop();
        setStatus("exchanging");
        setMessage("正在兑换任务票据…");
        try {
          const response = await fetch("/api/opc/session", {
            method: "POST",
            credentials: "same-origin",
            signal: AbortSignal.timeout(15000),
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              taskId,
              ticket: data.ticket,
              audience: data.audience,
              taskTitle: taskTitle || undefined,
            }),
          });
          const payload = await response.json();
          if (!response.ok) {
            throw new Error(payload.error || "会话交接失败，请返回 OPC 重新打开");
          }
          opcWindow.postMessage(
            { kind: "opc-task-service-accepted", taskId },
            configuredOrigin,
          );
          setStatus("done");
          setMessage("交接成功，正在进入工作台…");
          location.replace(payload.redirectTo || "/");
        } catch (error) {
          setStatus("error");
          setMessage(error instanceof Error ? error.message : String(error));
        }
      }

      window.addEventListener("message", onMessage);
      const ready = () => {
        opcWindow.postMessage(
          { kind: "opc-task-service-ready", service: "modeling-service" },
          configuredOrigin,
        );
      };
      setStatus("waiting");
      setMessage("等待 OPC 授权…");
      timer = setInterval(ready, 1200);
      deadline = setTimeout(() => {
        stop();
        setStatus("error");
        setMessage("交接超时，请从 OPC 重新打开");
      }, 15000);
      ready();
    }

    void run();
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      if (deadline) clearTimeout(deadline);
    };
  }, [taskId, taskTitle]);

  const isError = status === "error";
  return (
    <main
      style={{
        minHeight: "100vh",
        display: "grid",
        placeItems: "center",
        padding: 24,
        // Hard colors: global --bg is light; do not inherit low-contrast tokens.
        background: "#111827",
        color: "#f9fafb",
        fontFamily: "var(--font-sans), system-ui, sans-serif",
      }}
    >
      <div style={{ maxWidth: 520, textAlign: "center", lineHeight: 1.6 }}>
        <div style={{ fontSize: 13, color: "#9ca3af", marginBottom: 8 }}>
          OPC 任务交接
        </div>
        <div
          style={{
            fontSize: 20,
            fontWeight: 650,
            marginBottom: 12,
            color: isError ? "#fca5a5" : "#f9fafb",
          }}
        >
          {isError ? "无法进入" : "正在连接建模平台"}
        </div>
        <div style={{ color: "#e5e7eb", fontSize: 15 }}>{message}</div>
        {taskId ? (
          <div
            style={{
              marginTop: 16,
              fontSize: 12,
              color: "#9ca3af",
              wordBreak: "break-all",
            }}
          >
            taskId: {taskId}
          </div>
        ) : null}
        {isError ? (
          <div style={{ marginTop: 20, fontSize: 13, color: "#d1d5db" }}>
            请回到 OPC 任务页，再次点击「打开流程」（不要手动复制 URL 打开）。
          </div>
        ) : null}
      </div>
    </main>
  );
}

export default function TaskPage() {
  return (
    <Suspense
      fallback={
        <main style={{ padding: 28, color: "var(--muted, #999)" }}>
          加载 OPC 入口…
        </main>
      }
    >
      <TaskHandshakeInner />
    </Suspense>
  );
}

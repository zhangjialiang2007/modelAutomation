"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { ChatApp } from "../components/ChatApp";

function WorkInner() {
  const sp = useSearchParams();
  const caseName = sp.get("case");
  const autoContinue = sp.get("autoContinue") === "1";
  const autoStart = sp.get("autostart") === "1";
  return (
    <ChatApp
      initialCase={caseName}
      autoContinue={autoContinue}
      autoStart={autoStart}
    />
  );
}

export default function WorkPage() {
  return (
    <Suspense
      fallback={
        <div style={{ padding: 28, color: "var(--muted)" }}>加载工作区…</div>
      }
    >
      <WorkInner />
    </Suspense>
  );
}

"use client";

import type { ReactNode } from "react";
import { AgentRunProvider } from "./AgentRunProvider";

export function Providers({ children }: { children: ReactNode }) {
  return <AgentRunProvider>{children}</AgentRunProvider>;
}

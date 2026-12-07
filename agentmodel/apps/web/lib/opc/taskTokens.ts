import type { AgentUsage } from "@agent/runtime";
import { getBindingByCase } from "@/lib/opc/bindings";
import {
  addSchedulerTaskTokens,
  pushSchedulerTaskTokensSoon,
} from "@/lib/opc/schedulerClient";

/** Attribute an LLM usage delta to the OPC task bound to this case. */
export function noteCaseLlmUsage(
  caseName: string | undefined | null,
  usage: AgentUsage | undefined | null,
  taskIdHint?: string | null,
): void {
  if (!usage || !(usage.totalTokens > 0)) return;
  const hint = String(taskIdHint || "").trim();
  const binding = caseName ? getBindingByCase(caseName) : null;
  const taskId = hint || binding?.taskId || "";
  if (!taskId) return;
  addSchedulerTaskTokens(taskId, usage);
  pushSchedulerTaskTokensSoon();
}

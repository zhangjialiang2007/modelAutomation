export type SkillSummary = {
  name: string;
  description: string;
  path: string;
};

export type Skill = SkillSummary & {
  body: string;
  frontmatter: Record<string, unknown>;
};

export type ContentPart =
  | { type: "text"; text: string }
  | {
      type: "image_url";
      image_url: { url: string; detail?: "auto" | "low" | "high" };
    };

export type ChatContent = string | ContentPart[];

export type ChatMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: ChatContent;
  tool_call_id?: string;
  name?: string;
  tool_calls?: ToolCall[];
};

/** 从多模态 content 取出纯文本（用于 case 名解析等）。 */
export function contentText(content: ChatContent | undefined | null): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  return content
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map((p) => p.text)
    .join("\n");
}

export type ToolCall = {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
};

export type AgentUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
};

export type AgentEvent =
  | { type: "session"; sessionId: string }
  | { type: "text_delta"; text: string }
  | { type: "skill_loaded"; name: string }
  | { type: "tool_call"; id: string; name: string; arguments: string }
  | { type: "tool_result"; id: string; name: string; result: string }
  | { type: "status"; message: string }
  | { type: "usage"; usage: AgentUsage }
  | { type: "done"; sessionId: string }
  | { type: "error"; message: string };

export type LlmConfig = {
  apiKey: string;
  baseURL?: string;
  model: string;
};

export type AgentConfig = LlmConfig & {
  skillsDir: string;
  workspaceDir: string;
  maxToolRounds?: number;
  /** LLM 临时故障重试次数（不含首次），默认 10 */
  maxLlmRetries?: number;
  /** 首次重试等待毫秒，之后指数退避，默认 1500 */
  llmRetryBaseMs?: number;
  img2thingjsRoot?: string;
  img2thingjsEditorPort?: number;
};

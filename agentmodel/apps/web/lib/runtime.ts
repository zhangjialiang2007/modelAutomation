import fs from "node:fs";
import path from "node:path";
import { AgentRuntime, resolveImg2ThingjsRoot } from "@agent/runtime";
import { resolveAgentRoot } from "@/lib/agentRoot";
import { resolveClientLlmDefaults } from "@/lib/clientConfig";
import { isOpcWorkspaceUser } from "@/lib/auth";
import { readWorkerLlmOverlay } from "@/lib/opc/workerLlm";

/** 页面未配置且无 env 时的兜底默认值 */
export const DEFAULT_LLM = {
  apiKey: "",
  baseURL: "https://token.uino.com/v1",
  model: "gpt-6.2-astra",
} as const;

/** test 账号初始化默认（可用 TEST_OPENAI_* 覆盖） */
export const TEST_DEFAULT_LLM = {
  apiKey: "",
  baseURL: "https://token.uino.com/v1",
  model: "gpt-6.2-astra",
} as const;

/** OPC 统一模型（侧栏不展示；由服务端强制注入，客户端不可改） */
export const OPC_DEFAULT_LLM = {
  apiKey: "",
  baseURL: "https://token.uino.com/v1",
  model: "gpt-6.2-astra",
} as const;

function resolveRoot() {
  return resolveAgentRoot();
}

declare global {
  // eslint-disable-next-line no-var
  var __agentRuntime: AgentRuntime | undefined;
  // eslint-disable-next-line no-var
  var __agentRuntimeVersion: string | undefined;
}

const RUNTIME_VERSION = "user-modeling-prompt-v79";

export function getDefaultLlmFromEnv() {
  // Client install: prefer %APPDATA% config file over process env
  if ((process.env.SKILLAGENT_CONFIG_PATH || "").trim()) {
    return resolveClientLlmDefaults();
  }
  return {
    apiKey: process.env.OPENAI_API_KEY || DEFAULT_LLM.apiKey,
    baseURL: process.env.OPENAI_BASE_URL || DEFAULT_LLM.baseURL,
    model: process.env.OPENAI_MODEL || DEFAULT_LLM.model,
  };
}

/**
 * OPC 统一 Key/渠道。
 * 优先级：调度台下发的 worker-llm.json 非空字段 >
 * OPC_OPENAI_* > OPENAI_* > 默认值。
 */
export function getOpcManagedLlm() {
  const overlay = readWorkerLlmOverlay();
  return {
    apiKey:
      overlay?.apiKey ||
      process.env.OPC_OPENAI_API_KEY ||
      OPC_DEFAULT_LLM.apiKey,
    baseURL:
      overlay?.baseURL ||
      process.env.OPC_OPENAI_BASE_URL ||
      process.env.OPENAI_BASE_URL ||
      OPC_DEFAULT_LLM.baseURL,
    model:
      overlay?.model ||
      process.env.OPC_OPENAI_MODEL ||
      process.env.OPENAI_MODEL ||
      OPC_DEFAULT_LLM.model,
  };
}

/** Per-login defaults. test 固定走 uino 渠道默认，避免继承 admin 的浏览器旧配置语义。 */
export function getDefaultLlmForUser(userId?: string | null) {
  const id = String(userId || "")
    .trim()
    .toLowerCase();
  if (id === "test") {
    return {
      // 不继承 OPENAI_API_KEY，避免 test 侧栏预填 admin 密钥
      apiKey: process.env.TEST_OPENAI_API_KEY || TEST_DEFAULT_LLM.apiKey,
      baseURL:
        process.env.TEST_OPENAI_BASE_URL || TEST_DEFAULT_LLM.baseURL,
      model: process.env.TEST_OPENAI_MODEL || TEST_DEFAULT_LLM.model,
    };
  }
  if (isOpcWorkspaceUser(id)) {
    return getOpcManagedLlm();
  }
  return getDefaultLlmFromEnv();
}

export function getRuntime(): AgentRuntime {
  if (
    globalThis.__agentRuntime &&
    globalThis.__agentRuntimeVersion === RUNTIME_VERSION
  ) {
    return globalThis.__agentRuntime;
  }

  const root = resolveRoot();
  const skillsDir = path.join(root, "skills");
  // Client: keep mutable data under SKILLAGENT_DATA_DIR (APPDATA), not install dir
  const dataHome = (process.env.SKILLAGENT_DATA_DIR || "").trim()
    ? path.resolve(process.env.SKILLAGENT_DATA_DIR!)
    : root;
  const workspaceDir = path.join(dataHome, ".workspace");
  const dataDir = path.join(dataHome, "data");

  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  const llm = getDefaultLlmFromEnv();
  const img2Root = resolveImg2ThingjsRoot(
    root,
    process.env.IMG2THINGJS_ROOT,
  );
  const img2Port = Number(process.env.IMG2THINGJS_EDITOR_PORT || "8787");

  globalThis.__agentRuntime = new AgentRuntime(
    {
      apiKey: llm.apiKey,
      baseURL: llm.baseURL,
      model: llm.model,
      skillsDir,
      workspaceDir,
      img2thingjsRoot: img2Root,
      img2thingjsEditorPort: Number.isFinite(img2Port) ? img2Port : 8787,
      maxToolRounds: 200,
      maxLlmRetries: 10,
      llmRetryBaseMs: 1500,
    },
    dataDir,
  );
  globalThis.__agentRuntimeVersion = RUNTIME_VERSION;

  return globalThis.__agentRuntime;
}

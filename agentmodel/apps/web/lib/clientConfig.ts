import fs from "node:fs";
import path from "node:path";

export type ClientLlmConfig = {
  apiKey: string;
  baseURL: string;
  model: string;
};

export type ClientConfigFile = {
  version: 1;
  llm: ClientLlmConfig;
};

const FALLBACK = {
  apiKey: "",
  baseURL: "https://token.uino.com/v1",
  model: "gpt-6.2-astra",
} as const;

function defaultConfig(): ClientConfigFile {
  return {
    version: 1,
    llm: {
      apiKey: "",
      baseURL: FALLBACK.baseURL,
      model: FALLBACK.model,
    },
  };
}

/** Path to on-disk client config (Electron sets SKILLAGENT_CONFIG_PATH). */
export function getClientConfigPath(): string | null {
  const p = (process.env.SKILLAGENT_CONFIG_PATH || "").trim();
  return p ? path.resolve(p) : null;
}

export function readClientConfig(): ClientConfigFile | null {
  const file = getClientConfigPath();
  if (!file || !fs.existsSync(file)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<ClientConfigFile>;
    const llm = (raw?.llm && typeof raw.llm === "object"
      ? raw.llm
      : {}) as Partial<ClientLlmConfig>;
    return {
      version: 1,
      llm: {
        apiKey: typeof llm.apiKey === "string" ? llm.apiKey : "",
        baseURL:
          typeof llm.baseURL === "string" && llm.baseURL.trim()
            ? llm.baseURL.trim()
            : FALLBACK.baseURL,
        model:
          typeof llm.model === "string" && llm.model.trim()
            ? llm.model.trim()
            : FALLBACK.model,
      },
    };
  } catch {
    return null;
  }
}

export function writeClientConfig(partial: {
  llm?: Partial<ClientLlmConfig>;
}): ClientConfigFile {
  const file = getClientConfigPath();
  if (!file) {
    throw new Error("未设置 SKILLAGENT_CONFIG_PATH，无法持久化客户端配置");
  }
  const prev = readClientConfig() ?? defaultConfig();
  const next: ClientConfigFile = {
    version: 1,
    llm: {
      apiKey:
        typeof partial.llm?.apiKey === "string"
          ? partial.llm.apiKey
          : prev.llm.apiKey,
      baseURL:
        typeof partial.llm?.baseURL === "string" && partial.llm.baseURL.trim()
          ? partial.llm.baseURL.trim()
          : prev.llm.baseURL,
      model:
        typeof partial.llm?.model === "string" && partial.llm.model.trim()
          ? partial.llm.model.trim()
          : prev.llm.model,
    },
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return next;
}

/** Merge client config file → env for LLM defaults. */
export function resolveClientLlmDefaults(): ClientLlmConfig {
  const file = readClientConfig();
  return {
    apiKey:
      (file?.llm.apiKey || "").trim() ||
      process.env.OPENAI_API_KEY ||
      FALLBACK.apiKey,
    baseURL:
      (file?.llm.baseURL || "").trim() ||
      process.env.OPENAI_BASE_URL ||
      FALLBACK.baseURL,
    model:
      (file?.llm.model || "").trim() ||
      process.env.OPENAI_MODEL ||
      FALLBACK.model,
  };
}

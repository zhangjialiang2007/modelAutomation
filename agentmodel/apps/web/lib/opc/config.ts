/** OPC task-template integration (optional). Missing config disables OPC entry. */

function trimOrigin(raw: string): string {
  const s = String(raw || "").trim().replace(/\/+$/, "");
  if (!s) return "";
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    throw new Error(`无效 Origin: ${raw}`);
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new Error(`Origin 只能含协议/主机/端口: ${raw}`);
  }
  return `${url.protocol}//${url.host}`;
}

export type OpcConfig = {
  enabled: boolean;
  opcOrigin: string;
  serviceOrigin: string;
  accessSecret: string;
  callbackSecret: string;
  serviceName: string;
};

export function getOpcConfig(): OpcConfig {
  const opcOriginRaw = process.env.OPC_ORIGIN || "";
  const serviceOriginRaw =
    process.env.SERVICE_ORIGIN || process.env.OPC_SERVICE_ORIGIN || "";
  const accessSecret = String(process.env.OPC_ACCESS_SECRET || "").trim();
  const callbackSecret = String(process.env.OPC_CALLBACK_SECRET || "").trim();
  const serviceName = String(
    process.env.OPC_SERVICE_NAME || "modeling-service",
  ).trim() || "modeling-service";

  const opcOrigin = opcOriginRaw ? trimOrigin(opcOriginRaw) : "";
  const serviceOrigin = serviceOriginRaw ? trimOrigin(serviceOriginRaw) : "";

  const enabled = Boolean(
    opcOrigin && serviceOrigin && accessSecret && callbackSecret,
  );

  return {
    enabled,
    opcOrigin,
    serviceOrigin,
    accessSecret,
    callbackSecret,
    serviceName,
  };
}

export function requireOpcConfig(): OpcConfig {
  const cfg = getOpcConfig();
  if (!cfg.enabled) {
    throw new Error(
      "未配置 OPC：请设置 OPC_ORIGIN、SERVICE_ORIGIN、OPC_ACCESS_SECRET、OPC_CALLBACK_SECRET",
    );
  }
  if (cfg.accessSecret.length < 16 || cfg.callbackSecret.length < 16) {
    throw new Error("OPC_ACCESS_SECRET / OPC_CALLBACK_SECRET 各至少 16 字符");
  }
  if (cfg.accessSecret === cfg.callbackSecret) {
    throw new Error("OPC 访问密钥与回调密钥不能相同");
  }
  return cfg;
}

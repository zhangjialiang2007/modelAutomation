import { getOpcConfig } from "@/lib/opc/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public, non-secret OPC origins for the /task handshake page. */
export async function GET() {
  try {
    const cfg = getOpcConfig();
    if (!cfg.enabled) {
      return Response.json({
        enabled: false,
        error:
          "未配置 OPC：请设置 OPC_ORIGIN、SERVICE_ORIGIN、OPC_ACCESS_SECRET、OPC_CALLBACK_SECRET",
      });
    }
    return Response.json({
      enabled: true,
      opcOrigin: cfg.opcOrigin,
      serviceOrigin: cfg.serviceOrigin,
      serviceName: cfg.serviceName,
    });
  } catch (err) {
    return Response.json(
      {
        enabled: false,
        error: err instanceof Error ? err.message : String(err),
      },
      { status: 500 },
    );
  }
}

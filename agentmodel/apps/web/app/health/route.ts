import { getOpcConfig } from "@/lib/opc/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** OPC template health check — no auth. */
export async function GET() {
  const opc = getOpcConfig();
  return Response.json(
    {
      ok: true,
      service: opc.serviceName || "modeling-service",
      opcConfigured: opc.enabled,
      time: new Date().toISOString(),
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}

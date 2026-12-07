/**
 * 同一 Next 进程监听双端口：
 * - WEB_PORT（默认 3000）：本地网页
 * - OPC_PORT（默认 3030）：OPC 回调 / SERVICE_ORIGIN
 *
 * 用法：
 *   node scripts/dual-server.mjs          # dev
 *   node scripts/dual-server.mjs --prod   # production（next start 等价）
 */
if (
  process.argv.includes("--prod") ||
  process.env.npm_lifecycle_event === "start"
) {
  process.env.NODE_ENV = "production";
}

const { createServer } = await import("node:http");
const { parse } = await import("node:url");
const next = (await import("next")).default;

const dev = process.env.NODE_ENV !== "production";
const hostname = process.env.HOST || "0.0.0.0";
const webPort = Number(process.env.WEB_PORT || process.env.PORT || 3000);
const opcPort = Number(process.env.OPC_PORT || 3030);

if (!Number.isFinite(webPort) || webPort <= 0) {
  throw new Error(`无效 WEB_PORT: ${process.env.WEB_PORT || process.env.PORT}`);
}
if (!Number.isFinite(opcPort) || opcPort <= 0) {
  throw new Error(`无效 OPC_PORT: ${process.env.OPC_PORT}`);
}
if (webPort === opcPort) {
  throw new Error(`WEB_PORT 与 OPC_PORT 不能相同（当前均为 ${webPort}）`);
}

const app = next({ dev, hostname, port: webPort });
const handle = app.getRequestHandler();

function listen(port, label) {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const parsedUrl = parse(req.url || "/", true);
      handle(req, res, parsedUrl).catch((err) => {
        console.error(`[dual-server] ${label} handler error`, err);
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end("internal server error");
        }
      });
    });
    server.once("error", reject);
    server.listen(port, hostname, () => {
      console.log(`[dual-server] ${label} http://${hostname}:${port}`);
      resolve(server);
    });
  });
}

await app.prepare();

try {
  const { ensureSchedulerWorker } = await import(
    "./bootstrap-scheduler-worker.mjs"
  );
  ensureSchedulerWorker();
} catch (err) {
  console.warn(
    "[dual-server] scheduler bootstrap failed:",
    err instanceof Error ? err.message : err,
  );
}

try {
  const { ensureCasePurgeWorker } = await import("./purge-expired-cases.mjs");
  ensureCasePurgeWorker();
} catch (err) {
  console.warn(
    "[dual-server] case-purge bootstrap failed:",
    err instanceof Error ? err.message : err,
  );
}

await listen(webPort, "web");
await listen(opcPort, "opc");
console.log(
  `[dual-server] ready · 本地 ${webPort} · OPC/SERVICE_ORIGIN ${opcPort}`,
);

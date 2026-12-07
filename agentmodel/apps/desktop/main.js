"use strict";

const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const http = require("node:http");
const { spawn, spawnSync } = require("node:child_process");
const { app, BrowserWindow, dialog, shell, session } = require("electron");
const {
  resolvePaths,
  ensureUserDirs,
  readUserConfig,
  writeUserConfig,
} = require("./lib/paths");
const { setupAutoUpdate } = require("./lib/updater");

/** @type {import('node:child_process').ChildProcess | null} */
let serverProc = null;
/** @type {BrowserWindow | null} */
let mainWindow = null;
let quitting = false;
/** @type {string[]} */
const serverLogLines = [];

function log(...args) {
  const line = args
    .map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
    .join(" ");
  console.log("[TModel]", line);
  serverLogLines.push(`[${new Date().toISOString()}] ${line}`);
  if (serverLogLines.length > 400) serverLogLines.shift();
}

function appendBootLog(paths, text) {
  try {
    const file = path.join(path.dirname(paths.configPath), "boot.log");
    fs.appendFileSync(file, `${text}\n`, "utf8");
  } catch {
    /* ignore */
  }
}

function findFreePort(prefer = 3920) {
  return new Promise((resolve, reject) => {
    const tryPort = (port, attemptsLeft) => {
      const srv = net.createServer();
      srv.unref();
      srv.on("error", () => {
        if (attemptsLeft <= 0) reject(new Error("无可用端口"));
        else tryPort(port + 1, attemptsLeft - 1);
      });
      srv.listen(port, "127.0.0.1", () => {
        const p = /** @type {import('net').AddressInfo} */ (srv.address()).port;
        srv.close(() => resolve(p));
      });
    };
    tryPort(prefer, 40);
  });
}

function waitForHttp(url, timeoutMs = 60_000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (serverProc && serverProc.exitCode != null) {
        const tail = serverLogLines.slice(-30).join("\n");
        reject(
          new Error(
            `本地服务进程已退出 (code=${serverProc.exitCode}).\n${tail}`,
          ),
        );
        return;
      }
      const req = http.get(url, (res) => {
        res.resume();
        if ((res.statusCode || 500) < 500) {
          resolve(undefined);
          return;
        }
        if (Date.now() - start > timeoutMs) {
          reject(new Error(`服务启动超时: ${url}`));
          return;
        }
        setTimeout(tick, 400);
      });
      req.on("error", () => {
        if (Date.now() - start > timeoutMs) {
          const tail = serverLogLines.slice(-30).join("\n");
          reject(
            new Error(
              `服务启动超时: ${url}\n${tail || "(无服务日志)"}`,
            ),
          );
          return;
        }
        setTimeout(tick, 400);
      });
    };
    tick();
  });
}

function resolveNodeBinary(paths) {
  if (process.env.SKILLAGENT_NODE) return process.env.SKILLAGENT_NODE;
  const bundled = path.join(paths.skillagentRoot, "runtime", "node.exe");
  if (fs.existsSync(bundled)) return bundled;
  const bundledUnix = path.join(paths.skillagentRoot, "runtime", "node");
  if (fs.existsSync(bundledUnix)) return bundledUnix;
  return process.platform === "win32" ? "node.exe" : "node";
}

function resolvePythonBinary(paths) {
  if (process.env.PYTHON) return process.env.PYTHON;
  const win = path.join(paths.pythonRoot, "python.exe");
  if (fs.existsSync(win)) return win;
  const unix = path.join(paths.pythonRoot, "bin", "python3");
  if (fs.existsSync(unix)) return unix;
  return process.platform === "win32" ? "python" : "python3";
}

/** Prefer pnpm virtual store of next so sibling deps resolve even if hoist missed. */
function resolveNextNodePath(skillagentRoot) {
  const pnpmDir = path.join(skillagentRoot, "node_modules", ".pnpm");
  if (!fs.existsSync(pnpmDir)) return "";
  const nextStore = fs
    .readdirSync(pnpmDir)
    .find((name) => name.startsWith("next@"));
  if (!nextStore) return "";
  const nm = path.join(pnpmDir, nextStore, "node_modules");
  return fs.existsSync(nm) ? nm : "";
}

function buildServerEnv(paths, port) {
  const cfg = readUserConfig(paths) || {
    version: 1,
    llm: { apiKey: "", baseURL: "https://token.uino.com/v1", model: "gpt-6-astra" },
  };
  if (!fs.existsSync(paths.configPath)) {
    writeUserConfig(paths, cfg);
  }

  const nextNodePath = resolveNextNodePath(paths.skillagentRoot);
  const nodePathParts = [
    nextNodePath,
    path.join(paths.skillagentRoot, "apps", "web", "node_modules"),
    process.env.NODE_PATH || "",
  ].filter(Boolean);

  // Strip Electron-injected vars that can confuse a plain Node Next process
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("ELECTRON_") || key === "ELECTRON_RUN_AS_NODE") {
      delete env[key];
    }
  }

  const browsersPath = path.join(paths.skillagentRoot, "runtime", "ms-playwright");
  const pythonBin = resolvePythonBinary(paths);

  return {
    ...env,
    PORT: String(port),
    HOSTNAME: "127.0.0.1",
    SKILLAGENT_CLIENT_MODE: "1",
    CLIENT_MODE: "1",
    SKILLAGENT_ROOT: paths.skillagentRoot,
    SKILLAGENT_DATA_DIR: paths.dataDir,
    SKILLAGENT_CONFIG_PATH: paths.configPath,
    IMG2THINGJS_ROOT: paths.img2Root,
    IMG2THINGJS_EDITOR_PORT: process.env.IMG2THINGJS_EDITOR_PORT || "8787",
    PYTHON: pythonBin,
    // Capture scripts (capture_preview.py) need this to find bundled Chromium
    PLAYWRIGHT_BROWSERS_PATH: fs.existsSync(browsersPath)
      ? browsersPath
      : process.env.PLAYWRIGHT_BROWSERS_PATH || "",
    OPENAI_API_KEY: cfg.llm?.apiKey || "",
    OPENAI_BASE_URL: cfg.llm?.baseURL || "https://token.uino.com/v1",
    OPENAI_MODEL: cfg.llm?.model || "gpt-6-astra",
    NODE_ENV: "production",
    NODE_PATH: nodePathParts.join(path.delimiter),
  };
}

function startNextServer(paths, port) {
  const env = buildServerEnv(paths, port);
  const nodeBin = resolveNodeBinary(paths);
  const serverJs = paths.serverEntry;

  if (!fs.existsSync(serverJs)) {
    throw new Error(
      `找不到 Next 服务入口:\n${serverJs}\n请先运行: pnpm desktop:prepare`,
    );
  }

  const nextPkg = path.join(
    path.dirname(serverJs),
    "node_modules",
    "next",
    "package.json",
  );
  if (!fs.existsSync(nextPkg)) {
    throw new Error(`缺少 next 依赖: ${nextPkg}`);
  }

  log("starting Next", { nodeBin, serverJs, port, root: paths.skillagentRoot });
  appendBootLog(
    paths,
    `start node=${nodeBin} port=${port} PYTHON=${env.PYTHON} PLAYWRIGHT_BROWSERS_PATH=${env.PLAYWRIGHT_BROWSERS_PATH || "(unset)"}`,
  );

  // Soft self-check: warn in boot.log if capture stack missing
  try {
    const chk = spawnSync(
      env.PYTHON,
      ["-c", "from playwright.sync_api import sync_playwright; print('pw-ok')"],
      {
        encoding: "utf8",
        windowsHide: true,
        env: { ...env },
        timeout: 15_000,
      },
    );
    appendBootLog(
      paths,
      chk.status === 0
        ? "playwright: ok"
        : `playwright: MISSING (${(chk.stderr || chk.stdout || "").slice(0, 200)})`,
    );
  } catch (err) {
    appendBootLog(
      paths,
      `playwright check failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  serverProc = spawn(nodeBin, [serverJs], {
    cwd: path.dirname(serverJs),
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  serverProc.stdout?.on("data", (buf) => {
    const s = String(buf).trim();
    if (s) {
      log("server:", s);
      appendBootLog(paths, s);
    }
  });
  serverProc.stderr?.on("data", (buf) => {
    const s = String(buf).trim();
    if (s) {
      log("server err:", s);
      appendBootLog(paths, `ERR ${s}`);
    }
  });
  serverProc.on("exit", (code, signal) => {
    log("server exited", { code, signal });
    appendBootLog(paths, `exit code=${code} signal=${signal}`);
    // keep exitCode readable for waitForHttp; don't null proc until quit
    if (!quitting && mainWindow && !mainWindow.isDestroyed()) {
      dialog.showErrorBox(
        "TModel",
        `本地服务已退出 (code=${code}).\n日志: %APPDATA%\\TModel\\boot.log`,
      );
    }
  });
}

function createWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    title: "TModel",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
    show: false,
  });

  mainWindow.once("ready-to-show", () => mainWindow?.show());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });

  const url = `http://127.0.0.1:${port}/`;
  void mainWindow.loadURL(url);
}

async function setClientCookie(port) {
  await session.defaultSession.cookies.set({
    url: `http://127.0.0.1:${port}/`,
    name: "skillagent.client",
    value: "1",
    path: "/",
    httpOnly: true,
  });
}

async function bootstrap() {
  const paths = resolvePaths();
  ensureUserDirs(paths);
  log("paths", paths);
  try {
    fs.writeFileSync(
      path.join(path.dirname(paths.configPath), "boot.log"),
      `boot ${new Date().toISOString()}\n`,
      "utf8",
    );
  } catch {
    /* ignore */
  }

  const attach = (process.env.SKILLAGENT_ATTACH_URL || "").trim();
  if (attach) {
    const u = new URL(attach);
    const port = Number(u.port || 3000);
    await setClientCookie(port);
    createWindow(port);
    await mainWindow.loadURL(attach.endsWith("/") ? attach : `${attach}/`);
    return;
  }

  const port = await findFreePort(
    Number(process.env.SKILLAGENT_PORT || 3920) || 3920,
  );
  startNextServer(paths, port);
  const url = `http://127.0.0.1:${port}/`;
  await waitForHttp(url);
  await setClientCookie(port);
  createWindow(port);
  setupAutoUpdate(log);
}

function killServer() {
  if (!serverProc || serverProc.killed) return;
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(serverProc.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } else {
      serverProc.kill("SIGTERM");
    }
  } catch {
    /* ignore */
  }
  serverProc = null;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    bootstrap().catch((err) => {
      console.error(err);
      const msg = err instanceof Error ? err.message : String(err);
      dialog.showErrorBox(
        "TModel 启动失败",
        `${msg}\n\n详细日志: %APPDATA%\\TModel\\boot.log`,
      );
      app.quit();
    });
  });

  app.on("before-quit", () => {
    quitting = true;
    killServer();
  });

  app.on("window-all-closed", () => {
    quitting = true;
    killServer();
    app.quit();
  });
}

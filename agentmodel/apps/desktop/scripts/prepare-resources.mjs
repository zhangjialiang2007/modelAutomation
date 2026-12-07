#!/usr/bin/env node
/**
 * Prepare apps/desktop/resources/skillagent for Electron packaging / local desktop:dev.
 *
 * Steps:
 * 1. Build Next.js with SKILLAGENT_CLIENT_MODE=1 (standalone)
 * 2. Copy standalone + static assets
 * 3. Copy skills + projects/img2thingjs (no workspace cases)
 * 4. Optionally fetch Windows embeddable Python + Node into runtime/
 *
 * Usage:
 *   node apps/desktop/scripts/prepare-resources.mjs
 *   node apps/desktop/scripts/prepare-resources.mjs --skip-runtime
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import https from "node:https";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
const webDir = path.join(repoRoot, "apps", "web");
const outRoot = path.join(repoRoot, "apps", "desktop", "resources", "skillagent");
const skipRuntime = process.argv.includes("--skip-runtime");

function log(...a) {
  console.log("[prepare-resources]", ...a);
}

function rmrf(p) {
  fs.rmSync(p, { recursive: true, force: true });
}

function copyFile(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function copyDir(src, dest, opts = {}) {
  const ignore = new Set(opts.ignoreNames || []);
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (ignore.has(entry.name)) continue;
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      if (
        opts.skipImg2Workspace &&
        entry.name === "workspace" &&
        path.basename(src) === "img2thingjs"
      ) {
        fs.mkdirSync(to, { recursive: true });
        continue;
      }
      copyDir(from, to, opts);
    } else {
      copyFile(from, to);
    }
  }
}

/** Hoist pnpm next store packages into apps/web/node_modules. */
function hoistPnpmNextDeps(outRoot) {
  const pnpmDir = path.join(outRoot, "node_modules", ".pnpm");
  const webNm = path.join(outRoot, "apps", "web", "node_modules");
  if (!fs.existsSync(pnpmDir)) {
    throw new Error(`缺少 node_modules/.pnpm: ${pnpmDir}`);
  }
  const nextStore = fs
    .readdirSync(pnpmDir)
    .find((name) => name.startsWith("next@"));
  if (!nextStore) {
    throw new Error(`在 ${pnpmDir} 中找不到 next@*`);
  }
  const storeNm = path.join(pnpmDir, nextStore, "node_modules");
  fs.mkdirSync(webNm, { recursive: true });
  let count = 0;
  for (const name of fs.readdirSync(storeNm)) {
    const from = path.join(storeNm, name);
    const to = path.join(webNm, name);
    // Always refresh so we don't keep a broken partial next-only tree
    rmrf(to);
    fs.cpSync(from, to, { recursive: true, dereference: true });
    count += 1;
  }
  const styled = path.join(webNm, "styled-jsx", "package.json");
  if (!fs.existsSync(styled)) {
    throw new Error(`提升 next 依赖失败：缺少 styled-jsx (${styled})`);
  }
  log(`hoisted ${count} packages from ${nextStore} → apps/web/node_modules`);
}

function run(cmd, args, cwd, env = {}) {
  log("run", cmd, args.join(" "));
  const r = spawnSync(cmd, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (r.status !== 0) {
    throw new Error(`命令失败: ${cmd} ${args.join(" ")}`);
  }
}

function download(url, dest) {
  return new Promise((resolve, reject) => {
    log("download", url);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const file = createWriteStream(dest);
    https
      .get(url, (res) => {
        if (
          res.statusCode &&
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location
        ) {
          file.close();
          fs.unlinkSync(dest);
          download(res.headers.location, dest).then(resolve, reject);
          return;
        }
        if ((res.statusCode || 500) >= 400) {
          reject(new Error(`HTTP ${res.statusCode} for ${url}`));
          return;
        }
        pipeline(res, file).then(resolve, reject);
      })
      .on("error", reject);
  });
}

async function ensureWindowsPython(runtimeDir) {
  const pyDir = path.join(runtimeDir, "python");
  const marker = path.join(pyDir, "python.exe");
  if (fs.existsSync(marker)) {
    log("python already present");
    return;
  }
  // Official embeddable distro (stdlib only — enough for img2thingjs forge scripts)
  const ver = "3.12.7";
  const zipName = `python-${ver}-embed-amd64.zip`;
  const url = `https://www.python.org/ftp/python/${ver}/${zipName}`;
  const zipPath = path.join(runtimeDir, zipName);
  await download(url, zipPath);

  fs.mkdirSync(pyDir, { recursive: true });
  // Use PowerShell Expand-Archive (no extra deps)
  const r = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${pyDir.replace(/'/g, "''")}' -Force`,
    ],
    { stdio: "inherit" },
  );
  if (r.status !== 0) throw new Error("解压 Python embed 失败");
  fs.unlinkSync(zipPath);

  // Enable site + site-packages for pip / playwright
  for (const name of fs.readdirSync(pyDir)) {
    if (!name.endsWith("._pth")) continue;
    const pth = path.join(pyDir, name);
    let text = fs.readFileSync(pth, "utf8");
    text = text.replace(/^#\s*import\s+site\s*$/m, "import site");
    if (!text.includes("import site")) text += "\nimport site\n";
    if (!/Lib\\site-packages|Lib\/site-packages/.test(text)) {
      text = text.replace(
        /^(import site\s*)$/m,
        "Lib\\site-packages\n$1",
      );
    }
    fs.writeFileSync(pth, text, "utf8");
  }
  log("python ready", pyDir);
}

function runPython(pyExe, args, opts = {}) {
  const r = spawnSync(pyExe, args, {
    cwd: opts.cwd,
    env: { ...process.env, ...(opts.env || {}) },
    stdio: "inherit",
    windowsHide: true,
  });
  if (r.status !== 0) {
    throw new Error(
      `python 失败 (${r.status}): ${pyExe} ${args.join(" ")}`,
    );
  }
}

/**
 * Install pip + playwright into embeddable Python, and download Chromium
 * into runtime/ms-playwright (PLAYWRIGHT_BROWSERS_PATH).
 */
async function ensurePlaywright(runtimeDir) {
  const skipPw = process.argv.includes("--skip-playwright");
  const pyExe = path.join(runtimeDir, "python", "python.exe");
  const browsersDir = path.join(runtimeDir, "ms-playwright");
  const marker = path.join(browsersDir, ".skillagent-chromium-ok");

  if (skipPw) {
    log("skip playwright (--skip-playwright)");
    return;
  }
  if (!fs.existsSync(pyExe)) {
    throw new Error(`缺少内嵌 Python: ${pyExe}`);
  }

  // Re-assert ._pth allows site-packages (cached python may predate this fix)
  const pyDir = path.join(runtimeDir, "python");
  for (const name of fs.readdirSync(pyDir)) {
    if (!name.endsWith("._pth")) continue;
    const pth = path.join(pyDir, name);
    let text = fs.readFileSync(pth, "utf8");
    let changed = false;
    if (/^#\s*import\s+site\s*$/m.test(text)) {
      text = text.replace(/^#\s*import\s+site\s*$/m, "import site");
      changed = true;
    }
    if (!text.includes("import site")) {
      text += "\nimport site\n";
      changed = true;
    }
    if (!/Lib\\site-packages|Lib\/site-packages/.test(text)) {
      text = text.replace(/^(import site\s*)$/m, "Lib\\site-packages\n$1");
      changed = true;
    }
    if (changed) fs.writeFileSync(pth, text, "utf8");
  }

  const check = spawnSync(
    pyExe,
    ["-c", "from playwright.sync_api import sync_playwright; print('ok')"],
    { encoding: "utf8", windowsHide: true },
  );
  const hasModule = check.status === 0 && /ok/.test(check.stdout || "");

  if (!hasModule) {
    log("installing pip + playwright into embeddable Python…");
    const getPip = path.join(runtimeDir, "get-pip.py");
    if (!fs.existsSync(path.join(pyDir, "Scripts", "pip.exe")) &&
        !fs.existsSync(path.join(pyDir, "Lib", "site-packages", "pip"))) {
      await download("https://bootstrap.pypa.io/get-pip.py", getPip);
      runPython(pyExe, [getPip, "--no-warn-script-location"]);
      try {
        fs.unlinkSync(getPip);
      } catch {
        /* ignore */
      }
    }
    runPython(pyExe, [
      "-m",
      "pip",
      "install",
      "--no-warn-script-location",
      "playwright",
      "pillow",
    ]);
  } else {
    log("playwright module already present");
  }

  // Pillow is required for JPEG→PNG reference normalize (even if playwright already installed)
  const pillowChk = spawnSync(
    pyExe,
    ["-c", "from PIL import Image; print('pillow-ok')"],
    { encoding: "utf8", windowsHide: true },
  );
  if (pillowChk.status !== 0) {
    log("installing pillow…");
    runPython(pyExe, [
      "-m",
      "pip",
      "install",
      "--no-warn-script-location",
      "pillow",
    ]);
  } else {
    log("pillow already present");
  }

  fs.mkdirSync(browsersDir, { recursive: true });
  if (fs.existsSync(marker)) {
    log("chromium already present →", browsersDir);
    return;
  }

  log("downloading Chromium for Playwright…");
  runPython(
    pyExe,
    ["-m", "playwright", "install", "chromium"],
    { env: { PLAYWRIGHT_BROWSERS_PATH: browsersDir } },
  );

  // Sanity: at least one chromium-* dir
  const kids = fs.existsSync(browsersDir)
    ? fs.readdirSync(browsersDir)
    : [];
  if (!kids.some((n) => /chromium/i.test(n))) {
    throw new Error(
      `playwright install chromium 后未找到浏览器目录: ${browsersDir}`,
    );
  }
  fs.writeFileSync(
    marker,
    `${JSON.stringify({ at: new Date().toISOString(), dirs: kids }, null, 2)}\n`,
    "utf8",
  );
  log("playwright + chromium ready");
}

async function ensureWindowsNode(runtimeDir) {
  const nodeDir = path.join(runtimeDir, "node-dist");
  const nodeExe = path.join(runtimeDir, "node.exe");
  if (fs.existsSync(nodeExe)) {
    log("node already present");
    return;
  }
  const ver = "v20.18.1";
  const zipName = `node-${ver}-win-x64.zip`;
  const url = `https://nodejs.org/dist/${ver}/${zipName}`;
  const zipPath = path.join(runtimeDir, zipName);
  await download(url, zipPath);
  fs.mkdirSync(nodeDir, { recursive: true });
  const r = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${nodeDir.replace(/'/g, "''")}' -Force`,
    ],
    { stdio: "inherit" },
  );
  if (r.status !== 0) throw new Error("解压 Node 失败");
  fs.unlinkSync(zipPath);
  const extracted = path.join(nodeDir, `node-${ver}-win-x64`, "node.exe");
  if (!fs.existsSync(extracted)) {
    throw new Error(`未找到 ${extracted}`);
  }
  copyFile(extracted, nodeExe);
  rmrf(nodeDir);
  log("node ready", nodeExe);
}

async function main() {
  log("repo", repoRoot);

  // Keep previously downloaded Python/Node when --skip-runtime
  const runtimeDirFinal = path.join(outRoot, "runtime");
  const runtimeCache = path.join(
    repoRoot,
    "apps",
    "desktop",
    "resources",
    "_runtime-cache",
  );
  if (skipRuntime && fs.existsSync(runtimeDirFinal)) {
    rmrf(runtimeCache);
    fs.renameSync(runtimeDirFinal, runtimeCache);
    log("cached runtime →", runtimeCache);
  }

  rmrf(outRoot);
  fs.mkdirSync(outRoot, { recursive: true });

  // 1) Build Next standalone (CLIENT_MODE for Node env; middleware also uses cookie)
  // Force editor rewrite port 8787 so we do not bake apps/web/.env.local's 8788
  // (that port is for parallel web-dev; desktop main.js always starts :8787).
  run(
    "pnpm",
    ["--filter", "@agent/web", "build"],
    repoRoot,
    {
      SKILLAGENT_CLIENT_MODE: "1",
      CLIENT_MODE: "1",
      IMG2THINGJS_EDITOR_PORT: "8787",
    },
  );

  const standalone = path.join(webDir, ".next", "standalone");
  if (!fs.existsSync(path.join(standalone, "apps", "web", "server.js"))) {
    throw new Error(
      `standalone 产物缺失: ${path.join(standalone, "apps", "web", "server.js")}`,
    );
  }

  // 2) Copy standalone tree → outRoot
  // CRITICAL: pnpm leaves absolute symlinks under node_modules; must dereference
  // or the installed app cannot resolve `next` outside F:\AGENT.
  log("copy standalone (dereference symlinks)");
  fs.cpSync(standalone, outRoot, { recursive: true, dereference: true });

  // static + public next to apps/web
  const staticSrc = path.join(webDir, ".next", "static");
  const staticDest = path.join(outRoot, "apps", "web", ".next", "static");
  fs.cpSync(staticSrc, staticDest, { recursive: true });

  const publicSrc = path.join(webDir, "public");
  if (fs.existsSync(publicSrc)) {
    fs.cpSync(publicSrc, path.join(outRoot, "apps", "web", "public"), {
      recursive: true,
    });
  }

  const nextPkg = path.join(
    outRoot,
    "apps",
    "web",
    "node_modules",
    "next",
    "package.json",
  );
  if (!fs.existsSync(nextPkg)) {
    throw new Error(
      `standalone 复制后缺少 next（${nextPkg}）。pnpm symlink 解引用失败。`,
    );
  }
  log("next package ok");

  // pnpm: next's deps (styled-jsx, postcss, …) live as siblings under
  // .pnpm/next@*/node_modules/. Dereferencing apps/web/node_modules/next alone
  // drops them — hoist siblings so require('styled-jsx') works after install.
  hoistPnpmNextDeps(outRoot);

  // 3) skills + img2thingjs
  copyDir(path.join(repoRoot, "skills"), path.join(outRoot, "skills"));
  copyDir(
    path.join(repoRoot, "projects", "img2thingjs"),
    path.join(outRoot, "projects", "img2thingjs"),
    {
      skipImg2Workspace: true,
      ignoreNames: [
        "docs",
        ".cursor",
        ".agent",
        ".trae-cn",
        "node_modules",
        "__pycache__",
        ".workspace",
      ],
    },
  );

  // 4) runtime binaries (Windows MVP)
  const runtimeDir = path.join(outRoot, "runtime");
  fs.mkdirSync(runtimeDir, { recursive: true });
  if (skipRuntime && fs.existsSync(runtimeCache)) {
    rmrf(runtimeDir);
    fs.renameSync(runtimeCache, runtimeDir);
    log("restored runtime from cache");
  } else if (!skipRuntime && process.platform === "win32") {
    await ensureWindowsPython(runtimeDir);
    await ensureWindowsNode(runtimeDir);
  } else {
    log("skip runtime download (--skip-runtime or non-Windows)");
  }

  // 4b) Playwright + Chromium (always, unless --skip-playwright)
  if (process.platform === "win32" && fs.existsSync(path.join(runtimeDir, "python", "python.exe"))) {
    await ensurePlaywright(runtimeDir);
  }

  // Marker for Electron
  fs.writeFileSync(
    path.join(outRoot, "BUILD.json"),
    `${JSON.stringify(
      {
        builtAt: new Date().toISOString(),
        clientMode: true,
        platform: process.platform,
        playwright: fs.existsSync(
          path.join(runtimeDir, "ms-playwright", ".skillagent-chromium-ok"),
        ),
      },
      null,
      2,
    )}\n`,
  );

  log("done →", outRoot);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

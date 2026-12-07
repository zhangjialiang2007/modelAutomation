"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { app } = require("electron");

function userDataRoot() {
  const preferred = path.join(app.getPath("appData"), "TModel");
  const legacy = path.join(app.getPath("appData"), "SkillAgent");
  // One-time migrate so existing Key / projects keep working after rename.
  if (!fs.existsSync(preferred) && fs.existsSync(legacy)) {
    try {
      fs.renameSync(legacy, preferred);
    } catch {
      return legacy;
    }
  }
  return preferred;
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    if (entry.name === "__pycache__") continue;
    // Skip huge/demo workspaces from the template; users create their own
    if (entry.name === "workspace" && path.basename(src) === "img2thingjs") {
      fs.mkdirSync(path.join(dest, "workspace"), { recursive: true });
      continue;
    }
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(from, to);
    else fs.copyFileSync(from, to);
  }
}

/** Overwrite dest tree from src (files/dirs); skips node_modules / __pycache__. */
function syncTree(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === ".git" ||
      entry.name === "__pycache__"
    ) {
      continue;
    }
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) syncTree(from, to);
    else {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    }
  }
}

/**
 * Ensure a writable img2thingjs tree under APPDATA (install dir is often read-only).
 * On upgrade, refresh scripts/templates/editor so CLI flags match the packaged JS.
 * Never touch workspace/ (user projects).
 */
function ensureWritableImg2(bundledImg2, dataDir) {
  const dest = path.join(dataDir, "img2thingjs");
  const marker = path.join(dest, "editor", "serve.py");
  if (!fs.existsSync(marker)) {
    if (!fs.existsSync(path.join(bundledImg2, "editor", "serve.py"))) {
      throw new Error(`内嵌 img2thingjs 缺失: ${bundledImg2}`);
    }
    copyDirRecursive(bundledImg2, dest);
  } else {
    // Critical: createProject now passes --kind/--backend; old APPDATA scripts break.
    const syncDirs = [
      "scripts",
      "templates/preview",
      "templates/blender",
      "editor",
      "src",
      "forge",
    ];
    for (const rel of syncDirs) {
      syncTree(path.join(bundledImg2, rel), path.join(dest, rel));
    }
    for (const rel of ["SKILL.md", "README.md"]) {
      const from = path.join(bundledImg2, rel);
      const to = path.join(dest, rel);
      if (fs.existsSync(from)) fs.copyFileSync(from, to);
    }
  }
  fs.mkdirSync(path.join(dest, "workspace"), { recursive: true });
  return dest;
}

/**
 * Layout:
 * - Dev: use repo .next/standalone or prepared resources/skillagent
 * - Packaged: process.resourcesPath/skillagent/*
 */
function resolvePaths() {
  const packaged = app.isPackaged;
  const userRoot = userDataRoot();
  const configPath = path.join(userRoot, "config.json");
  const dataDir = path.join(userRoot, "data-home");

  /** @type {string} */
  let skillagentRoot;
  /** @type {string} */
  let serverEntry;
  /** @type {string} */
  let bundledImg2;
  /** @type {string} */
  let pythonRoot;

  if (process.env.SKILLAGENT_ROOT) {
    skillagentRoot = path.resolve(process.env.SKILLAGENT_ROOT);
    serverEntry = path.join(skillagentRoot, "apps", "web", "server.js");
    bundledImg2 = path.join(skillagentRoot, "projects", "img2thingjs");
    pythonRoot = path.join(skillagentRoot, "runtime", "python");
  } else if (packaged) {
    skillagentRoot = path.join(process.resourcesPath, "skillagent");
    serverEntry = path.join(skillagentRoot, "apps", "web", "server.js");
    bundledImg2 = path.join(skillagentRoot, "projects", "img2thingjs");
    pythonRoot = path.join(skillagentRoot, "runtime", "python");
  } else {
    const repoRoot = path.resolve(__dirname, "../..");
    const prepared = path.join(__dirname, "resources", "skillagent");
    if (fs.existsSync(path.join(prepared, "apps", "web", "server.js"))) {
      skillagentRoot = prepared;
      serverEntry = path.join(prepared, "apps", "web", "server.js");
      bundledImg2 = path.join(prepared, "projects", "img2thingjs");
      pythonRoot = path.join(prepared, "runtime", "python");
    } else {
      skillagentRoot = repoRoot;
      serverEntry = path.join(
        repoRoot,
        "apps",
        "web",
        ".next",
        "standalone",
        "apps",
        "web",
        "server.js",
      );
      bundledImg2 = path.join(repoRoot, "projects", "img2thingjs");
      pythonRoot = path.join(
        repoRoot,
        "apps",
        "desktop",
        "resources",
        "skillagent",
        "runtime",
        "python",
      );
    }
  }

  return {
    packaged,
    skillagentRoot,
    serverEntry,
    bundledImg2,
    pythonRoot,
    configPath,
    dataDir,
    /** filled by ensureUserDirs */
    img2Root: "",
  };
}

function ensureUserDirs(paths) {
  fs.mkdirSync(paths.dataDir, { recursive: true });
  fs.mkdirSync(path.dirname(paths.configPath), { recursive: true });
  fs.mkdirSync(path.join(paths.dataDir, ".workspace"), { recursive: true });
  fs.mkdirSync(path.join(paths.dataDir, "data"), { recursive: true });
  paths.img2Root = ensureWritableImg2(paths.bundledImg2, paths.dataDir);
}

function readUserConfig(paths) {
  try {
    if (!fs.existsSync(paths.configPath)) return null;
    return JSON.parse(fs.readFileSync(paths.configPath, "utf8"));
  } catch {
    return null;
  }
}

function writeUserConfig(paths, cfg) {
  fs.mkdirSync(path.dirname(paths.configPath), { recursive: true });
  fs.writeFileSync(paths.configPath, `${JSON.stringify(cfg, null, 2)}\n`, "utf8");
}

module.exports = {
  resolvePaths,
  ensureUserDirs,
  readUserConfig,
  writeUserConfig,
  userDataRoot,
};

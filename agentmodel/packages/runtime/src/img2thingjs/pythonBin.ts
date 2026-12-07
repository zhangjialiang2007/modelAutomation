import fs from "node:fs";
import path from "node:path";

/**
 * Resolve Python CLI for editor / paint / shrink / init_workspace.
 * Debian/Ubuntu usually only ship `python3` (no `python` → spawn ENOENT).
 * Windows Store stub (`WindowsApps\python.exe`) looks like a hit but exits 9009.
 */

function isUsablePythonExe(exe: string): boolean {
  const p = String(exe || "").trim();
  if (!p) return false;
  // Bare command names (python / python3 / py) — let PATH resolve later.
  if (!/[\\/]/.test(p) && !/\.exe$/i.test(p)) return true;
  if (!fs.existsSync(p)) return false;
  const norm = p.replace(/\//g, "\\").toLowerCase();
  // Microsoft Store alias / App Execution Alias stub — not a real interpreter.
  if (norm.includes("\\windowsapps\\python")) return false;
  if (norm.includes("\\windowsapps\\python3")) return false;
  return true;
}

/** Prefer Blender's embeddable CPython when BLENDER_PATH points at blender.exe. */
function pythonBesideBlender(blenderExe?: string | null): string | null {
  const blender = String(
    blenderExe || process.env.BLENDER_PATH || "",
  ).trim();
  if (!blender || !fs.existsSync(blender)) return null;
  const root = path.dirname(blender);
  // Portable / Foundation layout: <root>/<ver>/python/bin/python.exe
  try {
    for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      if (!/^\d+\.\d+/.test(ent.name)) continue;
      const cand = path.join(root, ent.name, "python", "bin", "python.exe");
      if (isUsablePythonExe(cand)) return cand;
    }
  } catch {
    /* ignore */
  }
  const fallbacks = [
    path.join(root, "python", "bin", "python.exe"),
    path.join(root, "python", "python.exe"),
  ];
  for (const cand of fallbacks) {
    if (isUsablePythonExe(cand)) return cand;
  }
  return null;
}

function commonWindowsPythons(): string[] {
  const out: string[] = [];
  const local = process.env.LOCALAPPDATA || "";
  const pf = process.env.ProgramFiles || "C:\\Program Files";
  const candidates = [
    path.join(local, "Programs", "Python", "Python312", "python.exe"),
    path.join(local, "Programs", "Python", "Python311", "python.exe"),
    path.join(local, "Programs", "Python", "Python310", "python.exe"),
    path.join(pf, "Python312", "python.exe"),
    path.join(pf, "Python311", "python.exe"),
    path.join(pf, "Python310", "python.exe"),
  ];
  for (const c of candidates) {
    if (isUsablePythonExe(c)) out.push(c);
  }
  return out;
}

export function resolvePythonBin(explicit?: string | null): string {
  const fromArg = String(explicit || "").trim();
  if (fromArg && isUsablePythonExe(fromArg)) return fromArg;

  const fromEnv = String(process.env.PYTHON || "").trim();
  if (fromEnv && isUsablePythonExe(fromEnv)) return fromEnv;

  const fromBlender = pythonBesideBlender();
  if (fromBlender) return fromBlender;

  if (process.platform === "win32") {
    const common = commonWindowsPythons();
    if (common[0]) return common[0];
    // `py -3` is often available via the Python launcher even when `python` is a Store stub.
    // Callers spawn a single binary; return absolute python if we found none else "py"
    // is not ideal without args. Stick to blender/common, else last-resort "python".
    return "python";
  }
  return "python3";
}

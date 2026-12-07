import fs from "node:fs";
import path from "node:path";

/**
 * Resolve monorepo / packaged TModel root.
 * Priority: SKILLAGENT_ROOT → walk up from cwd looking for projects/img2thingjs → apps/web ../../
 */
export function resolveAgentRoot(): string {
  const fromEnv = (process.env.SKILLAGENT_ROOT || "").trim();
  if (fromEnv) {
    return path.resolve(fromEnv);
  }

  const cwd = process.cwd();
  const candidates = [
    cwd,
    path.resolve(cwd, "../.."),
    path.resolve(cwd, "../../.."),
    path.resolve(cwd, ".."),
  ];

  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, "projects", "img2thingjs", "editor", "serve.py"))
    ) {
      return dir;
    }
  }

  // Dev default: apps/web → repo root
  return path.resolve(cwd, "../..");
}

export function isClientMode(): boolean {
  // Bracket access avoids Next build-time inlining of missing env to ""
  const v = String(
    process.env["SKILLAGENT_CLIENT_MODE"] || process.env["CLIENT_MODE"] || "",
  )
    .trim()
    .toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

import fs from "node:fs";
import path from "node:path";

/** Default location when img2thingjs is vendored inside this monorepo. */
export const DEFAULT_IMG2THINGJS_REL = path.join("projects", "img2thingjs");

/**
 * Same-origin public base (proxied by Next.js → local editor/serve.py).
 * Users only see http://localhost:3000/img2-editor/...
 */
export const IMG2_EDITOR_PUBLIC_BASE = "/img2-editor";

export function publicEditorHome(): string {
  return `${IMG2_EDITOR_PUBLIC_BASE}/`;
}

export function publicCasePreviewUrl(
  caseName: string,
  passId = "structural-pass",
  userId = "admin",
): string {
  return `${IMG2_EDITOR_PUBLIC_BASE}/case/${encodeURIComponent(userId)}/${encodeURIComponent(caseName)}/preview.html?pass=${passId}&from=editor&follow=1`;
}

/** Backend loopback URL used by server-side probes / spawn checks. */
export function editorBackendOrigin(port = 8787): string {
  return `http://127.0.0.1:${port}`;
}

/**
 * Resolve img2thingjs project root.
 * - absolute IMG2THINGJS_ROOT → as-is
 * - relative IMG2THINGJS_ROOT → relative to agentRepoRoot
 * - unset → agentRepoRoot/projects/img2thingjs
 */
export function resolveImg2ThingjsRoot(
  agentRepoRoot: string,
  envValue?: string | null,
): string | undefined {
  const raw = (envValue ?? "").trim();
  const candidate = raw
    ? path.isAbsolute(raw)
      ? raw
      : path.resolve(agentRepoRoot, raw)
    : path.resolve(agentRepoRoot, DEFAULT_IMG2THINGJS_REL);

  if (!fs.existsSync(candidate)) {
    return undefined;
  }
  // Must look like the img2thingjs project (editor entry present)
  if (!fs.existsSync(path.join(candidate, "editor", "serve.py"))) {
    return undefined;
  }
  return candidate;
}

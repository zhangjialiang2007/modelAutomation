from pathlib import Path
import re

p = Path(r"f:\AGENT\packages\runtime\src\img2thingjs\service.ts")
text = p.read_text(encoding="utf-8")

# listCases
old = """export function listCases(rootInput?: string): CaseSummary[] {
  const root = requireRoot(rootInput);
  const ws = path.join(root, "workspace");
  if (!fs.existsSync(ws)) return [];

  return fs
    .readdirSync(ws, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const dir = path.join(ws, d.name);
      const handoff = path.join(dir, "reviews", "editor-handoff.json");
      const cont = path.join(dir, "AGENT_CONTINUE.md");
      const st = fs.statSync(dir);
      const hasHandoff = fs.existsSync(handoff);
      const hint = readCasePipelineHint(dir, d.name);
      const refPath = path.join(dir, "reference.png");
      const refMtime = hint.hasReference
        ? fs.statSync(refPath).mtimeMs
        : 0;
      const thumb = resolveCaseThumb(root, dir, d.name, hint.currentPass);
      const referenceUrls = listCaseReferenceUrls(root, dir, d.name);
      return {
        name: d.name,
        hasHandoff,
        hasContinue: fs.existsSync(cont),
        mtimeMs: st.mtimeMs,
        previewHint: hint.previewHint,
        statusLabel: hint.statusLabel,
        currentPass: hint.currentPass,
        hasReference: hint.hasReference,
        referenceUrl: hint.hasReference
          ? ensureListThumbUrl(root, d.name, "reference.png", 320) ||
            publicCaseFileUrl(d.name, "reference.png", refMtime)
          : null,
        thumbUrl: thumb.thumbUrl,
        thumbKind: thumb.thumbKind,
        thumbPass: thumb.thumbPass,
        referenceUrls,
        referenceCount: referenceUrls.length,
      } satisfies CaseSummary;
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
}"""

new = """export function listCases(rootInput: string | undefined, userId: string): CaseSummary[] {
  const root = requireRoot(rootInput);
  const user = assertUserId(userId);
  const ws = path.join(root, "workspace", user);
  if (!fs.existsSync(ws)) return [];

  return fs
    .readdirSync(ws, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const dir = path.join(ws, d.name);
      const handoff = path.join(dir, "reviews", "editor-handoff.json");
      const cont = path.join(dir, "AGENT_CONTINUE.md");
      const st = fs.statSync(dir);
      const hasHandoff = fs.existsSync(handoff);
      const hint = readCasePipelineHint(dir, d.name, user);
      const refPath = path.join(dir, "reference.png");
      const refMtime = hint.hasReference
        ? fs.statSync(refPath).mtimeMs
        : 0;
      const thumb = resolveCaseThumb(root, dir, user, d.name, hint.currentPass);
      const referenceUrls = listCaseReferenceUrls(root, dir, user, d.name);
      return {
        name: d.name,
        hasHandoff,
        hasContinue: fs.existsSync(cont),
        mtimeMs: st.mtimeMs,
        previewHint: hint.previewHint,
        statusLabel: hint.statusLabel,
        currentPass: hint.currentPass,
        hasReference: hint.hasReference,
        referenceUrl: hint.hasReference
          ? ensureListThumbUrl(root, user, d.name, "reference.png", 320) ||
            publicCaseFileUrl(user, d.name, "reference.png", refMtime)
          : null,
        thumbUrl: thumb.thumbUrl,
        thumbKind: thumb.thumbKind,
        thumbPass: thumb.thumbPass,
        referenceUrls,
        referenceCount: referenceUrls.length,
      } satisfies CaseSummary;
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
}"""

if old not in text:
    raise SystemExit("listCases block not found")
text = text.replace(old, new, 1)

# createProject — add userId
text = text.replace(
    """export async function createProject(params: {
  root?: string;
  name: string;
  referenceAbsPath: string;
  primaryViewpoint?: string;
  extraReferences?: Array<{ absPath: string; viewpoint?: string }>;
  /** @deprecated use extraReferences */
  extraReferenceAbsPaths?: string[];
  force?: boolean;
}): Promise<CaseSummary> {
  const root = requireRoot(params.root);
  const name = assertCaseName(params.name);
  if (!fs.existsSync(params.referenceAbsPath)) {
    throw new Error("参考图文件不存在");
  }
  const dest = caseDir(root, name);
  if (fs.existsSync(dest) && !params.force) {
    throw new Error(`项目已存在: ${name}`);
  }
  const primaryVp = (params.primaryViewpoint || "iso").trim() || "iso";
  const args = [
    name,
    "--reference",
    params.referenceAbsPath,
    "--primary-viewpoint",
    primaryVp,
  ];
  // Avoid passing Windows abs paths via --extra-reference (drive "C:" was
  // historically parsed as viewpoint). Write secondaries after init instead.
  if (params.force) args.push("--force");
  const cli = await runCli({
    root,
    script: "scripts/init_workspace.py",
    args,
    timeoutMs: 60_000,
  });
  const exit = Number(cli.match(/^exit=(-?\\d+)/m)?.[1] ?? 1);
  if (exit !== 0) {
    throw new Error(`创建项目失败 (exit=${exit}): ${cli.slice(0, 1500)}`);
  }
  const extras =
    params.extraReferences ??
    (params.extraReferenceAbsPaths ?? []).map((absPath) => ({ absPath }));
  const existingExtras = extras.filter((e) => fs.existsSync(e.absPath));
  // Always rewrite manifest so primary viewpoint + extras stay consistent
  writeSecondaryReferences(caseDir(root, name), existingExtras, primaryVp);
  const found = listCases(root).find((c) => c.name === name);
  if (!found) throw new Error(`创建后未找到项目: ${name}`);
  return found;
}""",
    """export async function createProject(params: {
  root?: string;
  userId: string;
  name: string;
  referenceAbsPath: string;
  primaryViewpoint?: string;
  extraReferences?: Array<{ absPath: string; viewpoint?: string }>;
  /** @deprecated use extraReferences */
  extraReferenceAbsPaths?: string[];
  force?: boolean;
}): Promise<CaseSummary> {
  const root = requireRoot(params.root);
  const user = assertUserId(params.userId);
  const name = assertCaseName(params.name);
  if (!fs.existsSync(params.referenceAbsPath)) {
    throw new Error("参考图文件不存在");
  }
  const dest = caseDir(root, name, user);
  if (fs.existsSync(dest) && !params.force) {
    throw new Error(`项目已存在: ${name}`);
  }
  fs.mkdirSync(path.join(root, "workspace", user), { recursive: true });
  const primaryVp = (params.primaryViewpoint || "iso").trim() || "iso";
  const args = [
    name,
    "--user",
    user,
    "--reference",
    params.referenceAbsPath,
    "--primary-viewpoint",
    primaryVp,
  ];
  // Avoid passing Windows abs paths via --extra-reference (drive "C:" was
  // historically parsed as viewpoint). Write secondaries after init instead.
  if (params.force) args.push("--force");
  const cli = await runCli({
    root,
    script: "scripts/init_workspace.py",
    args,
    timeoutMs: 60_000,
  });
  const exit = Number(cli.match(/^exit=(-?\\d+)/m)?.[1] ?? 1);
  if (exit !== 0) {
    throw new Error(`创建项目失败 (exit=${exit}): ${cli.slice(0, 1500)}`);
  }
  const extras =
    params.extraReferences ??
    (params.extraReferenceAbsPaths ?? []).map((absPath) => ({ absPath }));
  const existingExtras = extras.filter((e) => fs.existsSync(e.absPath));
  // Always rewrite manifest so primary viewpoint + extras stay consistent
  writeSecondaryReferences(caseDir(root, name, user), existingExtras, primaryVp);
  const found = listCases(root, user).find((c) => c.name === name);
  if (!found) throw new Error(`创建后未找到项目: ${name}`);
  return found;
}""",
)

p.write_text(text, encoding="utf-8")
print("ok list+create")

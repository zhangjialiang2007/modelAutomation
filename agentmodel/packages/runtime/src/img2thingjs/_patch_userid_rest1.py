from pathlib import Path

p = Path(r"f:\AGENT\packages\runtime\src\img2thingjs\service.ts")
text = p.read_text(encoding="utf-8")

text = text.replace(
    """export async function updateProjectReference(params: {
  root?: string;
  name: string;
  referenceAbsPath: string;
  primaryViewpoint?: string;
  extraReferences?: Array<{ absPath: string; viewpoint?: string }>;
  extraReferenceAbsPaths?: string[];
}): Promise<CaseSummary> {
  const root = requireRoot(params.root);
  const name = assertCaseName(params.name);
  const dest = caseDir(root, name);
  if (!fs.existsSync(dest)) throw new Error(`项目不存在: ${name}`);
  if (!fs.existsSync(params.referenceAbsPath)) {
    throw new Error("参考图文件不存在");
  }
  const cli = await runCli({
    root,
    script: "scripts/init_workspace.py",
    args: [name, "--update-reference", params.referenceAbsPath],
    timeoutMs: 60_000,
  });
  const exit = Number(cli.match(/^exit=(-?\\d+)/m)?.[1] ?? 1);
  if (exit !== 0) {
    throw new Error(`更新参考图失败 (exit=${exit}): ${cli.slice(0, 1500)}`);
  }
  const primaryVp = (params.primaryViewpoint || "iso").trim() || "iso";
  const extras =
    params.extraReferences ??
    (params.extraReferenceAbsPaths ?? []).map((absPath) => ({ absPath }));
  writeSecondaryReferences(
    dest,
    extras.filter((e) => fs.existsSync(e.absPath)),
    primaryVp,
  );
  const found = listCases(root).find((c) => c.name === name);
  if (!found) throw new Error(`更新后未找到项目: ${name}`);
  return found;
}

export function deleteProject(params: {
  root?: string;
  name: string;
}): { deleted: string; path: string } {
  const root = requireRoot(params.root);
  const name = assertCaseName(params.name);
  const dest = caseDir(root, name);
  if (!fs.existsSync(dest)) throw new Error(`项目不存在: ${name}`);
  fs.rmSync(dest, { recursive: true, force: true });
  return { deleted: name, path: `workspace/${name}` };
}

export function getContinueBundle(rootInput: string | undefined, caseName: string) {
  const root = requireRoot(rootInput);
  const dir = caseDir(root, caseName);""",
    """export async function updateProjectReference(params: {
  root?: string;
  userId: string;
  name: string;
  referenceAbsPath: string;
  primaryViewpoint?: string;
  extraReferences?: Array<{ absPath: string; viewpoint?: string }>;
  extraReferenceAbsPaths?: string[];
}): Promise<CaseSummary> {
  const root = requireRoot(params.root);
  const user = assertUserId(params.userId);
  const name = assertCaseName(params.name);
  const dest = caseDir(root, name, user);
  if (!fs.existsSync(dest)) throw new Error(`项目不存在: ${name}`);
  if (!fs.existsSync(params.referenceAbsPath)) {
    throw new Error("参考图文件不存在");
  }
  const cli = await runCli({
    root,
    script: "scripts/init_workspace.py",
    args: [name, "--user", user, "--update-reference", params.referenceAbsPath],
    timeoutMs: 60_000,
  });
  const exit = Number(cli.match(/^exit=(-?\\d+)/m)?.[1] ?? 1);
  if (exit !== 0) {
    throw new Error(`更新参考图失败 (exit=${exit}): ${cli.slice(0, 1500)}`);
  }
  const primaryVp = (params.primaryViewpoint || "iso").trim() || "iso";
  const extras =
    params.extraReferences ??
    (params.extraReferenceAbsPaths ?? []).map((absPath) => ({ absPath }));
  writeSecondaryReferences(
    dest,
    extras.filter((e) => fs.existsSync(e.absPath)),
    primaryVp,
  );
  const found = listCases(root, user).find((c) => c.name === name);
  if (!found) throw new Error(`更新后未找到项目: ${name}`);
  return found;
}

export function deleteProject(params: {
  root?: string;
  userId: string;
  name: string;
}): { deleted: string; path: string } {
  const root = requireRoot(params.root);
  const user = assertUserId(params.userId);
  const name = assertCaseName(params.name);
  const dest = caseDir(root, name, user);
  if (!fs.existsSync(dest)) throw new Error(`项目不存在: ${name}`);
  fs.rmSync(dest, { recursive: true, force: true });
  return { deleted: name, path: workspaceCaseRel(user, name) };
}

export function getContinueBundle(
  rootInput: string | undefined,
  caseName: string,
  userId: string,
) {
  const root = requireRoot(rootInput);
  const user = assertUserId(userId);
  const dir = caseDir(root, caseName, user);""",
)

# Fix remaining getContinueBundle body references - need to read current state
# Replace simple patterns globally carefully

# After getContinueBundle signature change, fix workspace strings that appear with caseName only
# We'll do function-scoped fixes by unique strings

text = text.replace(
    """    `请继续 img2thingjs case：workspace/${caseName}`,""",
    """    `请继续 img2thingjs case：${workspaceCaseRel(user, caseName)}`,""",
)

# inspectFactory call in getContinueBundle
text = text.replace(
    """  const inspect = inspectFactory(root, caseName);""",
    """  const inspect = inspectFactory(root, caseName, user);""",
    1,
)

text = text.replace(
    """    editorPreviewUrl: publicCasePreviewUrl(caseName, previewPass),""",
    """    editorPreviewUrl: publicCasePreviewUrl(caseName, previewPass, user),""",
    1,
)

p.write_text(text, encoding="utf-8")
print("ok update/delete/continue head")

from pathlib import Path

p = Path(r"f:\AGENT\packages\runtime\src\img2thingjs\service.ts")
text = p.read_text(encoding="utf-8")

text = text.replace(
    """export async function runGeometryHygiene(
  rootInput: string | undefined,
  caseName: string,
): Promise<{ ok: boolean; report: string }> {
  const root = requireRoot(rootInput);
  const factoryRel = `${workspaceCaseRel(user, caseName)}/src/createThingModel.js`;""",
    """export async function runGeometryHygiene(
  rootInput: string | undefined,
  caseName: string,
  userId: string,
): Promise<{ ok: boolean; report: string }> {
  const root = requireRoot(rootInput);
  const user = assertUserId(userId);
  const factoryRel = `${workspaceCaseRel(user, caseName)}/src/createThingModel.js`;""",
)

text = text.replace(
    """    factoryPath: `workspace/${caseName}/src/createThingModel.js`,""",
    """    factoryPath: `${workspaceCaseRel(user, caseName)}/src/createThingModel.js`,""",
)
text = text.replace(
    """    previewUrl: publicCasePreviewUrl(caseName, previewPass),
    factoryExcerpt: content.slice(0, 3500),
  };
}""",
    """    previewUrl: publicCasePreviewUrl(caseName, previewPass, user),
    factoryExcerpt: content.slice(0, 3500),
  };
}""",
)

text = text.replace(
    """export async function beginCaseContinue(params: {
  root?: string;
  caseName: string;
  editorPort?: number;
}): Promise<Record<string, unknown>> {
  const root = requireRoot(params.root);
  const caseName = params.caseName;
  const editorPort = params.editorPort ?? 8787;
  const bundle = getContinueBundle(root, caseName);
  const inspect = (bundle.inspect as ReturnType<typeof inspectFactory>) ??
    inspectFactory(root, caseName, editorPort);

  // Fix stale handoff copy that still says「尚无 reference」after project-create upload.
  const refFull = path.join(caseDir(root, caseName), "reference.png");
  const diskHasRef =
    fs.existsSync(refFull) && fs.statSync(refFull).size >= 8_000;
  if (diskHasRef) {
    const contPath = path.join(caseDir(root, caseName), "AGENT_CONTINUE.md");
    const handoffPath = path.join(
      caseDir(root, caseName),
      "reviews",
      "editor-handoff.json",
    );""",
    """export async function beginCaseContinue(params: {
  root?: string;
  userId: string;
  caseName: string;
  editorPort?: number;
}): Promise<Record<string, unknown>> {
  const root = requireRoot(params.root);
  const user = assertUserId(params.userId);
  const caseName = params.caseName;
  const editorPort = params.editorPort ?? 8787;
  const bundle = getContinueBundle(root, caseName, user);
  const inspect = (bundle.inspect as ReturnType<typeof inspectFactory>) ??
    inspectFactory(root, caseName, user, editorPort);

  // Fix stale handoff copy that still says「尚无 reference」after project-create upload.
  const refFull = path.join(caseDir(root, caseName, user), "reference.png");
  const diskHasRef =
    fs.existsSync(refFull) && fs.statSync(refFull).size >= 8_000;
  if (diskHasRef) {
    const contPath = path.join(caseDir(root, caseName, user), "AGENT_CONTINUE.md");
    const handoffPath = path.join(
      caseDir(root, caseName, user),
      "reviews",
      "editor-handoff.json",
    );""",
)

text = text.replace(
    """            : `Continue workspace/${caseName}. Envelope frozen from editor (overall W·D·H). Internal mass split must follow reference.png / references. Start at structural-pass; then form-refinement; then material-pass.`;""",
    """            : `Continue ${workspaceCaseRel(user, caseName)}. Envelope frozen from editor (overall W·D·H). Internal mass split must follow reference.png / references. Start at structural-pass; then form-refinement; then material-pass.`;""",
)

# Remaining workspace/${caseName} in beginCaseContinue prompt path
text = text.replace(
    """        `workspace/${caseName}`,""",
    """        workspaceCaseRel(user, caseName),""",
)

text = text.replace(
    """export async function afterFactoryWrite(params: {
  root?: string;
  caseName: string;
  editorPort?: number;
  /** 关连跑局改：跳过截图门禁与下一档推进，避免「为过门禁」整案重写 */
  localPatch?: boolean;
}): Promise<
  FactoryInspect & {
    statusCli?: string;
    pipelineCli?: string;
    nextPass?: string | null;
    gateFailed?: boolean;
  }
> {
  const root = requireRoot(params.root);
  const localPatch = params.localPatch === true;
  let inspect = inspectFactory(
    root,
    params.caseName,
    params.editorPort ?? 8787,
  );

  const hygiene = await runGeometryHygiene(root, params.caseName);""",
    """export async function afterFactoryWrite(params: {
  root?: string;
  userId: string;
  caseName: string;
  editorPort?: number;
  /** 关连跑局改：跳过截图门禁与下一档推进，避免「为过门禁」整案重写 */
  localPatch?: boolean;
}): Promise<
  FactoryInspect & {
    statusCli?: string;
    pipelineCli?: string;
    nextPass?: string | null;
    gateFailed?: boolean;
  }
> {
  const root = requireRoot(params.root);
  const user = assertUserId(params.userId);
  const localPatch = params.localPatch === true;
  let inspect = inspectFactory(
    root,
    params.caseName,
    user,
    params.editorPort ?? 8787,
  );

  const hygiene = await runGeometryHygiene(root, params.caseName, user);""",
)

text = text.replace(
    """    const ws = `workspace/${params.caseName}`;""",
    """    const ws = workspaceCaseRel(user, params.caseName);""",
)
text = text.replace(
    """  const ws = `workspace/${params.caseName}`;""",
    """  const ws = workspaceCaseRel(user, params.caseName);""",
)

p.write_text(text, encoding="utf-8")
print("ok hygiene/begin/after")

from pathlib import Path

p = Path(r"f:\AGENT\packages\runtime\src\img2thingjs\service.ts")
text = p.read_text(encoding="utf-8")

# CLI allow
text = text.replace(
    """  /^workspace\\/[a-zA-Z0-9._-]+\\/(intake|toolkit)\\/capture_preview\\.py$/,
];""",
    """  /^workspace\\/(admin|test)\\/[a-zA-Z0-9._-]+\\/(intake|toolkit)\\/capture_preview\\.py$/,
];""",
)
text = text.replace(
    "允许 scripts/*.py、forge/**/*.py、workspace/<case>/(intake|toolkit)/capture_preview.py",
    "允许 scripts/*.py、forge/**/*.py、workspace/<user>/<case>/(intake|toolkit)/capture_preview.py",
)

# ensureCaptureScript
text = text.replace(
    """export function ensureCaptureScript(
  root: string,
  caseName: string,
): string | null {
  const dir = caseDir(root, caseName);
  const intakeRel = `workspace/${caseName}/intake/capture_preview.py`;
  const toolkitRel = `workspace/${caseName}/toolkit/capture_preview.py`;""",
    """export function ensureCaptureScript(
  root: string,
  caseName: string,
  userId: string,
): string | null {
  const user = assertUserId(userId);
  const dir = caseDir(root, caseName, user);
  const intakeRel = `${workspaceCaseRel(user, caseName)}/intake/capture_preview.py`;
  const toolkitRel = `${workspaceCaseRel(user, caseName)}/toolkit/capture_preview.py`;""",
)

# captureCasePreview
text = text.replace(
    """export async function captureCasePreview(params: {
  root?: string;
  caseName: string;
  passId: string;
  factoryMtimeMs?: number | null;
}): Promise<{
  captureOk: boolean;
  capturePass: string;
  capturePath: string | null;
  cmpPath: string | null;
  captureReport: string;
}> {
  const root = requireRoot(params.root);
  const caseName = params.caseName;
  const passId = params.passId || "structural-pass";
  const scriptRel = ensureCaptureScript(root, caseName);""",
    """export async function captureCasePreview(params: {
  root?: string;
  userId: string;
  caseName: string;
  passId: string;
  factoryMtimeMs?: number | null;
}): Promise<{
  captureOk: boolean;
  capturePass: string;
  capturePath: string | null;
  cmpPath: string | null;
  captureReport: string;
}> {
  const root = requireRoot(params.root);
  const user = assertUserId(params.userId);
  const caseName = params.caseName;
  const passId = params.passId || "structural-pass";
  const scriptRel = ensureCaptureScript(root, caseName, user);""",
)

text = text.replace(
    """  const renderRel = `workspace/${caseName}/renders/${passId}.png`;
  const renderFull = path.join(root, ...renderRel.split("/"));
  const caseFull = caseDir(root, caseName);
  const refFull = path.join(caseFull, "reference.png");
  const cmpRel = `workspace/${caseName}/renders/cmp-${passId}.png`;""",
    """  const renderRel = `${workspaceCaseRel(user, caseName)}/renders/${passId}.png`;
  const renderFull = path.join(root, ...renderRel.split("/"));
  const caseFull = caseDir(root, caseName, user);
  const refFull = path.join(caseFull, "reference.png");
  const cmpRel = `${workspaceCaseRel(user, caseName)}/renders/cmp-${passId}.png`;""",
)

# reference path in capture leftover
text = text.replace(
    """          `workspace/${caseName}/reference.png`,""",
    """          `${workspaceCaseRel(user, caseName)}/reference.png`,""",
)

# getImg2Status
text = text.replace(
    """export function getImg2Status(config: { root?: string; editorPort?: number }) {
  const configured = Boolean(config.root?.trim());
  let rootExists = false;
  let canonicalExists = false;
  if (configured && config.root) {
    rootExists = fs.existsSync(path.resolve(config.root));
    if (rootExists) {
      canonicalExists = fs.existsSync(canonicalSkillPath(config.root));
    }
  }
  return {
    configured,
    root: config.root || null,
    rootExists,
    canonicalExists,
    editorPort: config.editorPort || 8787,
    cases: configured && rootExists ? listCases(config.root) : [],
  };
}""",
    """export function getImg2Status(config: {
  root?: string;
  editorPort?: number;
  userId?: string;
}) {
  const configured = Boolean(config.root?.trim());
  let rootExists = false;
  let canonicalExists = false;
  if (configured && config.root) {
    rootExists = fs.existsSync(path.resolve(config.root));
    if (rootExists) {
      canonicalExists = fs.existsSync(canonicalSkillPath(config.root));
    }
  }
  const userId = config.userId ? assertUserId(config.userId) : null;
  return {
    configured,
    root: config.root || null,
    rootExists,
    canonicalExists,
    editorPort: config.editorPort || 8787,
    userId,
    cases:
      configured && rootExists && userId ? listCases(config.root, userId) : [],
  };
}""",
)

# inspectFactory
text = text.replace(
    """export function inspectFactory(
  rootInput: string | undefined,
  caseName: string,
  editorPort = 8787,
): FactoryInspect {
  const root = requireRoot(rootInput);
  const dir = caseDir(root, caseName);
  const factoryPath = path.join(dir, "src", "createThingModel.js");""",
    """export function inspectFactory(
  rootInput: string | undefined,
  caseName: string,
  userId: string,
  editorPort = 8787,
): FactoryInspect {
  const root = requireRoot(rootInput);
  const user = assertUserId(userId);
  const dir = caseDir(root, caseName, user);
  const factoryPath = path.join(dir, "src", "createThingModel.js");""",
)

text = text.replace(
    """  const factoryRel = `workspace/${caseName}/src/createThingModel.js`;""",
    """  const factoryRel = `${workspaceCaseRel(user, caseName)}/src/createThingModel.js`;""",
)

p.write_text(text, encoding="utf-8")
print("ok capture/status/inspect")
